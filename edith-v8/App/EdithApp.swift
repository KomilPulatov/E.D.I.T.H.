import SwiftUI

@main
struct EdithApp: App {
    @StateObject private var host = WebHost()

    var body: some Scene {
        WindowGroup {
            WebScreen(host: host)
                .ignoresSafeArea(.container, edges: .bottom)
                .background(Color(red: 0.04, green: 0.09, blue: 0.11))
                .preferredColorScheme(.dark)
        }
    }
}
