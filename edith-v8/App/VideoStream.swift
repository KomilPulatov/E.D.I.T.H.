import CoreImage
import CoreMedia
import Foundation
import ImageIO
import Network
import VideoToolbox

/// Splits what an RTSP connection receives into media packets and text answers.
struct RTSPReader {
    enum Item { case packet(channel: UInt8, data: [UInt8]), answer(status: Int, headers: [String: String], body: String), request(cseq: String) }
    private var buffer: [UInt8] = []

    mutating func append(_ data: Data) { buffer.append(contentsOf: data) }

    mutating func next() -> Item? {
        while let first = buffer.first {
            if first == 0x24 { // "$": one media packet
                guard buffer.count >= 4 else { return nil }
                let end = 4 + (Int(buffer[2]) << 8 | Int(buffer[3]))
                guard buffer.count >= end else { return nil }
                let item = Item.packet(channel: buffer[1], data: Array(buffer[4..<end]))
                buffer.removeFirst(end)
                return item
            }
            guard first >= 0x41, first <= 0x5A else { buffer.removeFirst(); continue } // Text starts with a capital letter.
            guard let split = headerEnd() else {
                if buffer.count > 65536 { buffer.removeAll() }
                return nil
            }
            let lines = String(decoding: buffer[0..<split], as: UTF8.self).components(separatedBy: "\r\n")
            var headers: [String: String] = [:]
            for line in lines.dropFirst() {
                guard let colon = line.firstIndex(of: ":") else { continue }
                headers[line[..<colon].lowercased()] = line[line.index(after: colon)...].trimmingCharacters(in: .whitespaces)
            }
            let start = split + 4
            let size = min(max(Int(headers["content-length"] ?? "") ?? 0, 0), 1_000_000)
            guard buffer.count >= start + size else { return nil }
            let body = String(decoding: buffer[start..<(start + size)], as: UTF8.self)
            buffer.removeFirst(start + size)
            guard lines[0].hasPrefix("RTSP/") else { return .request(cseq: headers["cseq"] ?? "0") }
            let words = lines[0].split(separator: " ")
            return .answer(status: words.count > 1 ? Int(words[1]) ?? 0 : 0, headers: headers, body: body)
        }
        return nil
    }

    private func headerEnd() -> Int? {
        guard buffer.count >= 4 else { return nil }
        for i in 0...(buffer.count - 4) where buffer[i] == 13 && buffer[i + 1] == 10 && buffer[i + 2] == 13 && buffer[i + 3] == 10 { return i }
        return nil
    }
}

/// Rebuilds H.264 pictures from RTP packets. A picture with a missing packet is dropped, and so is all until the next complete one.
struct H264Assembler {
    private(set) var sps: [UInt8]?, pps: [UInt8]?
    private var units: [[UInt8]] = [], part: [UInt8]?, sequence: UInt16?, time: UInt32?, broken = true

    mutating func setParameters(_ unit: [UInt8]) {
        guard let first = unit.first else { return }
        if first & 31 == 7 { sps = unit } else if first & 31 == 8 { pps = unit }
    }

    /// Finished pictures as length-prefixed units, ready for VideoToolbox.
    mutating func push(_ packet: [UInt8]) -> [Data] {
        guard packet.count > 12, packet[0] >> 6 == 2 else { return [] }
        let number = UInt16(packet[2]) << 8 | UInt16(packet[3])
        if let sequence, number != sequence &+ 1 { broken = true; units = []; part = nil }
        sequence = number
        let stamp = packet[4..<8].reduce(UInt32(0)) { $0 << 8 | UInt32($1) }
        var start = 12 + Int(packet[0] & 15) * 4, end = packet.count
        if packet[0] & 0x10 != 0 {
            guard end >= start + 4 else { return [] }
            start += 4 + (Int(packet[start + 2]) << 8 | Int(packet[start + 3])) * 4
        }
        if packet[0] & 0x20 != 0 { end -= Int(packet[end - 1]) }
        guard end > start else { return [] }
        // Some cameras leave out the end mark, so a new time also ends a picture.
        var finished: [Data] = []
        if time != nil, time != stamp, let picture = finish() { finished.append(picture) }
        time = stamp
        let data = Array(packet[start..<end])
        switch data[0] & 31 {
        case 1...23:
            add(data)
        case 24: // Several small units in one packet.
            var i = 1
            while i + 2 <= data.count {
                let size = Int(data[i]) << 8 | Int(data[i + 1])
                guard size > 0, i + 2 + size <= data.count else { break }
                add(Array(data[(i + 2)..<(i + 2 + size)]))
                i += 2 + size
            }
        case 28: // A piece of a large unit.
            guard data.count > 2 else { break }
            if data[1] & 0x80 != 0 { part = [data[0] & 0xE0 | data[1] & 31] }
            part?.append(contentsOf: data[2...])
            if data[1] & 0x40 != 0, let whole = part { part = nil; add(whole) }
        default:
            break
        }
        if packet[1] & 0x80 != 0, let picture = finish() { finished.append(picture) }
        return finished
    }

    private mutating func add(_ unit: [UInt8]) {
        guard let first = unit.first else { return }
        switch first & 31 {
        case 7, 8: setParameters(unit)
        case 1, 5: units.append(unit)
        default: break
        }
    }

    private mutating func finish() -> Data? {
        defer { units = [] }
        guard !units.isEmpty else { return nil }
        if units.contains(where: { $0[0] & 31 == 5 }) { broken = false }
        guard !broken else { return nil }
        var out = Data()
        for unit in units {
            withUnsafeBytes(of: UInt32(unit.count).bigEndian) { out.append(contentsOf: $0) }
            out.append(contentsOf: unit)
        }
        return out
    }
}

/// Live video from the glasses. Pictures become JPEGs in memory for the face tracker in the page. Nothing is saved or sent.
final class VideoStream {
    var onLive: ((Bool) -> Void)?
    private let frames: FrameStore
    private let queue = DispatchQueue(label: "edith.video", qos: .userInitiated)
    private let url = "rtsp://192.168.169.1/h264"
    private var connection: NWConnection?
    private var reader = RTSPReader(), assembler = H264Assembler()
    private var decoder: VTDecompressionSession?, format: CMVideoFormatDescription?, usedSPS: [UInt8]?, usedPPS: [UInt8]?
    private var steps: [String] = [], waitingFor = "", session = "", cseq = 0, setups = 0
    private var videoChannel: UInt8 = 0
    private var running = false, live = false
    private var lastPacket = Date(), lastPicture = Date.distantPast, lastQuestion = Date()
    private var clock: DispatchSourceTimer?
    private let images = CIContext(options: [.cacheIntermediates: false])
    private let colors = CGColorSpace(name: CGColorSpace.sRGB)!

    init(frames: FrameStore) { self.frames = frames }

    func start() {
        queue.async { [self] in
            running = true
            open()
            let clock = DispatchSource.makeTimerSource(queue: queue)
            clock.schedule(deadline: .now() + 1, repeating: 1)
            clock.setEventHandler { [weak self] in self?.check() }
            clock.resume()
            self.clock = clock
        }
    }

    func stop() {
        queue.async { [self] in
            running = false
            clock?.cancel()
            clock = nil
            close()
        }
    }

    // MARK: Connection

    private func open() {
        close()
        guard running else { return }
        let options = NWParameters.tcp
        options.requiredInterfaceType = .wifi // The glasses' Wi-Fi has no internet, so iOS may prefer mobile data.
        let connection = NWConnection(host: "192.168.169.1", port: 554, using: options)
        self.connection = connection
        lastPacket = Date()
        connection.stateUpdateHandler = { [weak self, weak connection] state in
            guard let self, let connection, connection === self.connection else { return }
            if case .ready = state {
                self.lastPacket = Date()
                self.ask("DESCRIBE", self.url, ["Accept: application/sdp"])
                self.receive(connection)
            }
        }
        connection.start(queue: queue)
    }

    private func close() {
        connection?.stateUpdateHandler = nil
        connection?.cancel()
        connection = nil
        reader = RTSPReader()
        assembler = H264Assembler()
        if let decoder { VTDecompressionSessionInvalidate(decoder) }
        decoder = nil
        format = nil
        usedSPS = nil
        usedPPS = nil
        steps = []
        setups = 0
        session = ""
        waitingFor = ""
        if live { live = false; onLive?(false) }
    }

    private func check() {
        let quiet = Date().timeIntervalSince(lastPacket)
        if quiet > (live ? 5 : 4) { open(); return }
        if live, Date().timeIntervalSince(lastQuestion) > 25 {
            lastQuestion = Date()
            ask("OPTIONS", url)
        }
    }

    private func receive(_ connection: NWConnection) {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 65536) { [weak self] data, _, done, error in
            guard let self, connection === self.connection else { return }
            if let data { self.reader.append(data) }
            while connection === self.connection, let item = self.reader.next() { self.handle(item) }
            if done || error != nil { return } // check() connects again.
            if connection === self.connection { self.receive(connection) }
        }
    }

    private func write(_ text: String) {
        connection?.send(content: Data(text.utf8), completion: .contentProcessed { _ in })
    }

    private func ask(_ method: String, _ target: String, _ headers: [String] = []) {
        cseq += 1
        if method != "OPTIONS" { waitingFor = method }
        let lines = ["\(method) \(target) RTSP/1.0", "CSeq: \(cseq)", "User-Agent: EDITH"] + (session.isEmpty ? [] : ["Session: \(session)"]) + headers
        write(lines.joined(separator: "\r\n") + "\r\n\r\n")
    }

    private func handle(_ item: RTSPReader.Item) {
        switch item {
        case .packet(let channel, let data):
            lastPacket = Date()
            if channel == videoChannel { for picture in assembler.push(data) { decode(picture) } }
        case .request(let cseq):
            write("RTSP/1.0 200 OK\r\nCSeq: \(cseq)\r\n\r\n")
        case .answer(let status, let headers, let body):
            lastPacket = Date()
            if waitingFor.isEmpty { return } // The answer to a keep-alive question.
            guard status == 200 else { connection?.cancel(); return }
            advance(headers, body)
        }
    }

    private func advance(_ headers: [String: String], _ body: String) {
        if let value = headers["session"] { session = String(value.prefix { $0 != ";" }) }
        switch waitingFor {
        case "DESCRIBE":
            readDescription(body)
        case "SETUP":
            if setups == 1, let range = headers["transport"]?.range(of: "interleaved=") {
                videoChannel = UInt8(headers["transport"]![range.upperBound...].prefix { $0.isNumber }) ?? 0
            }
        case "PLAY":
            waitingFor = ""
            return
        default:
            return
        }
        if steps.isEmpty {
            ask("PLAY", url, ["Range: npt=0.000-"])
        } else {
            let track = steps.removeFirst()
            let first = setups * 2 // Video on 0 and 1, sound on 2 and 3.
            setups += 1
            ask("SETUP", track, ["Transport: RTP/AVP/TCP;unicast;interleaved=\(first)-\(first + 1)"])
        }
    }

    private func readDescription(_ text: String) {
        var kind = "", video = "", audio = ""
        for line in text.components(separatedBy: .newlines).map({ $0.trimmingCharacters(in: .whitespaces) }) {
            if line.hasPrefix("m=") { kind = String(line.dropFirst(2).prefix { $0 != " " }) }
            if line.hasPrefix("a=control:") {
                let name = String(line.dropFirst(10)), track = name.hasPrefix("rtsp://") ? name : url + "/" + name
                if kind == "video" { video = track } else if kind == "audio" { audio = track }
            }
            if kind == "video", let range = line.range(of: "sprop-parameter-sets=") {
                for part in line[range.upperBound...].prefix(while: { $0 != ";" }).split(separator: ",") {
                    if let unit = Data(base64Encoded: String(part)) { assembler.setParameters([UInt8](unit)) }
                }
            }
        }
        // Both tracks are requested in this order, as the glasses expect. Their live sound is silent and ignored.
        steps = [video.isEmpty ? url : video, audio.isEmpty ? url : audio]
        if audio.isEmpty { steps = [steps[0]] }
    }

    // MARK: Pictures

    private func decode(_ picture: Data) {
        guard let sps = assembler.sps, let pps = assembler.pps else { return }
        if decoder == nil || sps != usedSPS || pps != usedPPS { makeDecoder(sps, pps) }
        guard let decoder, let format else { return }
        var block: CMBlockBuffer?, sample: CMSampleBuffer?
        guard CMBlockBufferCreateWithMemoryBlock(allocator: kCFAllocatorDefault, memoryBlock: nil, blockLength: picture.count, blockAllocator: kCFAllocatorDefault,
                                                 customBlockSource: nil, offsetToData: 0, dataLength: picture.count, flags: kCMBlockBufferAssureMemoryNowFlag, blockBufferOut: &block) == noErr, let block else { return }
        let copied = picture.withUnsafeBytes { CMBlockBufferReplaceDataBytes(with: $0.baseAddress!, blockBuffer: block, offsetIntoDestination: 0, dataLength: picture.count) }
        guard copied == noErr else { return }
        var size = picture.count
        guard CMSampleBufferCreateReady(allocator: kCFAllocatorDefault, dataBuffer: block, formatDescription: format, sampleCount: 1, sampleTimingEntryCount: 0, sampleTimingArray: nil,
                                        sampleSizeEntryCount: 1, sampleSizeArray: &size, sampleBufferOut: &sample) == noErr, let sample else { return }
        let status = VTDecompressionSessionDecodeFrame(decoder, sampleBuffer: sample, flags: [], infoFlagsOut: nil) { [weak self] status, _, image, _, _ in
            if status == noErr, let image { self?.show(image) }
        }
        if status != noErr { // iOS ends the decoder when the app goes to the background.
            VTDecompressionSessionInvalidate(decoder)
            self.decoder = nil
        }
    }

    private func makeDecoder(_ sps: [UInt8], _ pps: [UInt8]) {
        if let decoder { VTDecompressionSessionInvalidate(decoder) }
        decoder = nil
        format = nil
        sps.withUnsafeBufferPointer { s in
            pps.withUnsafeBufferPointer { p in
                let sets = [s.baseAddress!, p.baseAddress!], sizes = [s.count, p.count]
                _ = CMVideoFormatDescriptionCreateFromH264ParameterSets(allocator: kCFAllocatorDefault, parameterSetCount: 2, parameterSetPointers: sets,
                                                                        parameterSetSizes: sizes, nalUnitHeaderLength: 4, formatDescriptionOut: &format)
            }
        }
        guard let format else { return }
        let pixels = [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_420YpCbCr8BiPlanarFullRange]
        if VTDecompressionSessionCreate(allocator: kCFAllocatorDefault, formatDescription: format, decoderSpecification: nil, imageBufferAttributes: pixels as CFDictionary,
                                        outputCallback: nil, decompressionSessionOut: &decoder) == noErr {
            usedSPS = sps
            usedPPS = pps
        }
    }

    // Runs on the queue above, because decoding is not asynchronous.
    private func show(_ image: CVImageBuffer) {
        guard Date().timeIntervalSince(lastPicture) > 0.065 else { return }
        lastPicture = Date()
        let picture = CIImage(cvImageBuffer: image)
        let scale = min(1, 1024 / picture.extent.width)
        let small = picture.transformed(by: CGAffineTransform(scaleX: scale, y: scale))
        let quality = [CIImageRepresentationOption(rawValue: kCGImageDestinationLossyCompressionQuality as String): 0.8]
        guard let jpeg = images.jpegRepresentation(of: small, colorSpace: colors, options: quality) else { return }
        frames.put(jpeg)
        if !live { live = true; onLive?(true) }
    }
}
