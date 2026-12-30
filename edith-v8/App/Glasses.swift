import CoreBluetooth
import Foundation
import NetworkExtension

/// CY05 / CY03 messages, as checked on a real CY05 in v7 (edith-v7/glasses.py).
enum GlassesProtocol {
    static let commands = CBUUID(string: "AA13"), replies = CBUUID(string: "AA14")
    static let battery: UInt8 = 0x17, wifiName: UInt8 = 0x25, finish: UInt8 = 0x44, live: UInt8 = 0x67
    static let password = "12345678" // Fixed by the maker for every pair.

    static func frame(_ command: UInt8, _ payload: [UInt8] = []) -> Data {
        let body = [command] + payload
        let sum = body.reduce(UInt8(0)) { $0 &+ $1 }
        return Data([0xAB, 0x55, UInt8((body.count + 1) >> 8), UInt8((body.count + 1) & 255)] + body + [sum])
    }

    /// Removes complete replies from the front of the buffer.
    static func parse(_ buffer: inout [UInt8]) -> [(command: UInt8, payload: [UInt8])] {
        var found: [(command: UInt8, payload: [UInt8])] = []
        var i = 0
        while i + 4 <= buffer.count {
            guard buffer[i] == 0xAC, buffer[i + 1] == 0x55 else { i += 1; continue }
            let size = Int(buffer[i + 2]) << 8 | Int(buffer[i + 3])
            guard size >= 2, size <= 4096 else { i += 2; continue }
            guard i + 4 + size <= buffer.count else { break }
            let body = Array(buffer[(i + 4)..<(i + 4 + size)])
            i += 4 + size
            if body.dropLast().reduce(UInt8(0), { $0 &+ $1 }) == body[size - 1] {
                found.append((command: body[0], payload: Array(body[1..<(size - 1)])))
            }
        }
        buffer.removeFirst(i)
        return found
    }

    static func name(_ payload: [UInt8]) -> String? {
        let text = payload.prefix(32).prefix { $0 >= 0x20 && $0 < 0x7F }
        return text.count < 4 ? nil : String(decoding: text, as: UTF8.self).trimmingCharacters(in: .whitespaces)
    }
}

/// Keeps the glasses connected over Bluetooth, starts live view and opens the video once this phone is on their Wi-Fi.
final class Glasses: NSObject, CBCentralManagerDelegate, CBPeripheralDelegate {
    var onChange: (([String: Any]) -> Void)?
    private(set) var active = false
    private let frames: FrameStore
    private var central: CBCentralManager?
    private var glasses: CBPeripheral?
    private var channel: CBCharacteristic?
    private var buffer: [UInt8] = []
    private var battery: Int?
    private var wifi: String?
    private var stream: VideoStream?
    private var timer: Timer?
    private var state = "off", message = ""

    init(frames: FrameStore) { self.frames = frames }

    func start() {
        guard !active else { return }
        active = true
        if channel != nil, glasses?.state == .connected { startLive(); return } // Turned off and on again quickly.
        set("searching", "Looking for the glasses. Turn them on and close the Star Glasses app.")
        if let central { if central.state == .poweredOn { scan() } else { centralManagerDidUpdateState(central) } }
        else { central = CBCentralManager(delegate: self, queue: .main) }
    }

    func stop() {
        guard active else { return }
        active = false
        send(GlassesProtocol.finish, [0x30, 0x01])
        central?.stopScan()
        let leaving = glasses
        endVideo()
        // Leave a moment for the message above to go out.
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { [weak self] in
            guard let self, !self.active, let leaving else { return }
            self.central?.cancelPeripheralConnection(leaving)
        }
        set("off", "")
    }

    private func set(_ state: String, _ message: String) {
        self.state = state
        self.message = message
        var status: [String: Any] = ["state": state, "message": message]
        if let battery { status["battery"] = battery }
        if let wifi { status["wifi"] = wifi; status["password"] = GlassesProtocol.password }
        onChange?(status)
    }

    private func scan() {
        guard active, glasses == nil else { return }
        central?.scanForPeripherals(withServices: nil)
    }

    private func send(_ command: UInt8, _ payload: [UInt8] = []) {
        guard let glasses, let channel, glasses.state == .connected else { return }
        glasses.writeValue(GlassesProtocol.frame(command, payload), for: channel, type: .withResponse)
    }

    private func endVideo() {
        timer?.invalidate()
        timer = nil
        stream?.stop()
        stream = nil
        frames.put(nil)
        if let wifi { NEHotspotConfigurationManager.shared.removeConfiguration(forSSID: wifi) }
        wifi = nil
        buffer = []
    }

    // MARK: Bluetooth

    func centralManagerDidUpdateState(_ central: CBCentralManager) {
        guard active else { return }
        switch central.state {
        case .poweredOn: scan()
        case .poweredOff: set("error", "Turn on Bluetooth.")
        case .unauthorized: set("error", "Allow Bluetooth for EDITH in Settings.")
        case .unsupported: set("error", "This device has no Bluetooth. Run EDITH on an iPhone.")
        default: break
        }
    }

    func centralManager(_ central: CBCentralManager, didDiscover peripheral: CBPeripheral, advertisementData: [String: Any], rssi: NSNumber) {
        let name = (advertisementData[CBAdvertisementDataLocalNameKey] as? String ?? peripheral.name ?? "").uppercased()
        guard active, glasses == nil, name.hasPrefix("CY05") || name.hasPrefix("CY03") else { return }
        central.stopScan()
        glasses = peripheral
        peripheral.delegate = self
        set("connecting", "Connecting to the glasses.")
        central.connect(peripheral)
    }

    func centralManager(_ central: CBCentralManager, didConnect peripheral: CBPeripheral) {
        peripheral.discoverServices([CBUUID(string: "AA12")])
    }

    func centralManager(_ central: CBCentralManager, didFailToConnect peripheral: CBPeripheral, error: Error?) { lost() }

    func centralManager(_ central: CBCentralManager, didDisconnectPeripheral peripheral: CBPeripheral, error: Error?) { lost() }

    private func lost() {
        glasses = nil
        channel = nil
        endVideo()
        guard active else { return }
        set("searching", "The glasses disconnected. Looking for them again.")
        DispatchQueue.main.asyncAfter(deadline: .now() + 2) { [weak self] in self?.scan() }
    }

    func peripheral(_ peripheral: CBPeripheral, didDiscoverServices error: Error?) {
        for service in peripheral.services ?? [] {
            peripheral.discoverCharacteristics([GlassesProtocol.commands, GlassesProtocol.replies], for: service)
        }
    }

    func peripheral(_ peripheral: CBPeripheral, didDiscoverCharacteristicsFor service: CBService, error: Error?) {
        for found in service.characteristics ?? [] {
            if found.uuid == GlassesProtocol.commands { channel = found }
            if found.uuid == GlassesProtocol.replies { peripheral.setNotifyValue(true, for: found) }
        }
    }

    func peripheral(_ peripheral: CBPeripheral, didUpdateNotificationStateFor characteristic: CBCharacteristic, error: Error?) {
        guard active, characteristic.isNotifying else { return }
        startLive()
    }

    private func startLive() {
        set("connecting", "Starting live view.")
        DispatchQueue.main.asyncAfter(deadline: .now() + 1) { [weak self] in
            guard let self, self.active else { return }
            self.send(GlassesProtocol.battery, [0])
            self.send(GlassesProtocol.live, [0x30])
        }
        // Regular questions keep the link in use, so the glasses do not switch off.
        timer?.invalidate()
        timer = Timer.scheduledTimer(withTimeInterval: 20, repeats: true) { [weak self] _ in
            guard let self else { return }
            self.send(GlassesProtocol.battery, [0])
            if self.wifi == nil { self.send(GlassesProtocol.live, [0x30]) }
        }
    }

    func peripheral(_ peripheral: CBPeripheral, didUpdateValueFor characteristic: CBCharacteristic, error: Error?) {
        guard active, characteristic.uuid == GlassesProtocol.replies, let value = characteristic.value else { return }
        buffer.append(contentsOf: value)
        for reply in GlassesProtocol.parse(&buffer) {
            if reply.command == GlassesProtocol.battery, reply.payload.count >= 2 {
                battery = Int(reply.payload[0] & 15) * 10 + Int(reply.payload[1] & 15)
                set(state, message)
            } else if reply.command == GlassesProtocol.wifiName, wifi == nil, let name = GlassesProtocol.name(reply.payload) {
                wifi = name
                join(name)
            }
        }
    }

    // MARK: Wi-Fi and video

    private func join(_ name: String) {
        set("wifi", "Joining the glasses' Wi-Fi.")
        let request = NEHotspotConfiguration(ssid: name, passphrase: GlassesProtocol.password, isWEP: false)
        request.joinOnce = true
        NEHotspotConfigurationManager.shared.apply(request) { [weak self] error in
            DispatchQueue.main.async {
                guard let self, self.wifi == name, self.state == "wifi" else { return }
                // A free Apple account may not join by itself, so the user does it in Settings.
                let joined = error == nil || (error as NSError?)?.code == NEHotspotConfigurationError.alreadyAssociated.rawValue
                self.set("wifi", joined ? "Opening the video." : "Open Settings > Wi-Fi and join this network, then come back.")
            }
        }
        // Tries until the phone is on that network.
        let stream = VideoStream(frames: frames)
        stream.onLive = { [weak self] live in
            DispatchQueue.main.async {
                guard let self, self.active, self.wifi == name else { return }
                self.set(live ? "live" : "wifi", live ? "Live." : "Waiting for the video. Stay on the glasses' Wi-Fi.")
            }
        }
        self.stream = stream
        stream.start()
    }
}
