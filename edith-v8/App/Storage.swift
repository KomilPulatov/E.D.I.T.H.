import Foundation
import Security

/// The Gemini API key, kept only on this iPhone. The page can save or delete it, but never read it.
enum Keychain {
    private static let item: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: "edith", kSecAttrAccount as String: "gemini-api-key"]

    static func read() -> String? {
        var found: CFTypeRef?
        let query = item.merging([kSecReturnData as String: true, kSecMatchLimit as String: kSecMatchLimitOne]) { $1 }
        guard SecItemCopyMatching(query as CFDictionary, &found) == errSecSuccess, let data = found as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    static func save(_ key: String) throws {
        delete()
        let query = item.merging([kSecValueData as String: Data(key.utf8), kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly]) { $1 }
        guard SecItemAdd(query as CFDictionary, nil) == errSecSuccess else { throw EdithError("The key could not be saved.") }
    }

    static func delete() { SecItemDelete(item as CFDictionary) }
}

/// Saved lie checks in the app's Documents folder, which the Files app and Finder can copy. Same layout as edith-v7/lie-tests.
enum SavedTests {
    private static var folder: URL { FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0].appendingPathComponent("lie-tests") }
    private static func matches(_ text: String, _ pattern: String) -> Bool { text.range(of: "^\(pattern)$", options: .regularExpression) != nil }
    private static let test = "[0-9]{8}-[0-9]{6}-[0-9a-f]{6}", file = "[0-9]{4,}\\.(json|wav)"

    static func write(test name: String, name file: String, data: Data) throws {
        guard matches(name, test), matches(file, Self.file) else { throw EdithError("Bad file name") }
        let place = folder.appendingPathComponent(name)
        try FileManager.default.createDirectory(at: place, withIntermediateDirectories: true)
        var root = folder
        var values = URLResourceValues()
        values.isExcludedFromBackup = true // Recordings of people stay out of iCloud backups.
        try? root.setResourceValues(values)
        try data.write(to: place.appendingPathComponent(file), options: [.atomic, .completeFileProtection])
    }

    /// The text of every answer file.
    static func answers() -> [String] {
        tests().flatMap { files(in: $0) }.filter { $0.pathExtension == "json" }.compactMap { try? String(contentsOf: $0, encoding: .utf8) }
    }

    /// Deletes all saved tests, and nothing else that may be in the folder.
    static func clear() throws {
        for place in tests() {
            for found in files(in: place) { try FileManager.default.removeItem(at: found) }
            if (try? FileManager.default.contentsOfDirectory(atPath: place.path))?.isEmpty == true { try FileManager.default.removeItem(at: place) }
        }
    }

    private static func tests() -> [URL] { list(folder).filter { matches($0.lastPathComponent, test) } }
    private static func files(in place: URL) -> [URL] { list(place).filter { matches($0.lastPathComponent, file) } }
    private static func list(_ place: URL) -> [URL] { (try? FileManager.default.contentsOfDirectory(at: place, includingPropertiesForKeys: nil)) ?? [] }
}
