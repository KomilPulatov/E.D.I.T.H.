import AVFoundation

/// Sends 16 kHz, 16-bit mono sound from the iPhone or the glasses, 100 ms at a time.
final class Microphone {
    var onAudio: ((Data) -> Void)?
    var onProblem: ((String) -> Void)?
    private var engine = AVAudioEngine()
    private let output = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16000, channels: 1, interleaved: true)!
    private var pending = Data()
    private var observer: NSObjectProtocol?
    private var running = false

    /// Returns the name of the microphone in use.
    func start(useGlasses: Bool) async throws -> String {
        guard await AVAudioApplication.requestRecordPermission() else { throw EdithError("Allow the microphone for EDITH in Settings.") }
        stop()
        let session = AVAudioSession.sharedInstance()
        try session.setCategory(.playAndRecord, mode: .default, options: [.allowBluetooth])
        try session.setActive(true)
        let wanted: AVAudioSession.Port = useGlasses ? .bluetoothHFP : .builtInMic
        guard let input = session.availableInputs?.first(where: { $0.portType == wanted }) else {
            stop()
            throw EdithError(useGlasses ? "The glasses are not connected as a headset. Pair them in Settings > Bluetooth, or use the iPhone microphone." : "No microphone was found.")
        }
        try session.setPreferredInput(input)
        engine = AVAudioEngine() // A new one, so it does not keep the previous microphone's format.
        running = true
        do { try run() } catch { stop(); throw error }
        // Another device or a call can change the microphone while it is running.
        observer = NotificationCenter.default.addObserver(forName: .AVAudioEngineConfigurationChange, object: engine, queue: .main) { [weak self] _ in
            guard let self, self.running else { return }
            do { try self.run() } catch { self.onProblem?("The microphone stopped. Start again.") }
        }
        return input.portName
    }

    func stop() {
        if let observer { NotificationCenter.default.removeObserver(observer) }
        observer = nil
        if running {
            engine.inputNode.removeTap(onBus: 0)
            engine.stop()
        }
        running = false
        pending = Data()
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }

    private func run() throws {
        engine.inputNode.removeTap(onBus: 0)
        engine.stop()
        let input = engine.inputNode.outputFormat(forBus: 0)
        guard input.sampleRate > 0, input.channelCount > 0, let converter = AVAudioConverter(from: input, to: output) else { throw EdithError("The microphone could not start.") }
        engine.inputNode.installTap(onBus: 0, bufferSize: 2048, format: input) { [weak self] buffer, _ in self?.convert(buffer, converter) }
        engine.prepare()
        try engine.start()
    }

    private func convert(_ buffer: AVAudioPCMBuffer, _ converter: AVAudioConverter) {
        let room = AVAudioFrameCount(Double(buffer.frameLength) * 16000 / buffer.format.sampleRate) + 64
        guard let out = AVAudioPCMBuffer(pcmFormat: output, frameCapacity: room) else { return }
        var used = false
        var problem: NSError?
        converter.convert(to: out, error: &problem) { _, status in
            if used { status.pointee = .noDataNow; return nil }
            used = true
            status.pointee = .haveData
            return buffer
        }
        guard problem == nil, out.frameLength > 0, let samples = out.int16ChannelData else { return }
        pending.append(Data(bytes: samples[0], count: Int(out.frameLength) * 2))
        while pending.count >= 3200 {
            onAudio?(Data(pending.prefix(3200)))
            pending = Data(pending.dropFirst(3200))
        }
    }
}
