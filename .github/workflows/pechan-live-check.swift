import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

@main struct PechanLiveCheck {
    @MainActor static func wait(_ app: AppManager) async throws -> Course {
        app.startOnce()
        let deadline = ContinuousClock.now + .seconds(60)
        while app.isLoading && ContinuousClock.now < deadline {
            try await Task.sleep(for: .milliseconds(50))
        }
        guard !app.isLoading, let course = app.course else { fatalError("cold bootstrap failure: \(String(describing: app.updateFailure))") }
        return course
    }

    @MainActor static func main() async throws {
        let old = CommandLine.arguments.contains("--old")
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let suite = "pechan-live." + UUID().uuidString
        let defaults = UserDefaults(suiteName: suite)!
        defer { try? FileManager.default.removeItem(at: root); defaults.removePersistentDomain(forName: suite) }
        let app = AppManager(defaults: defaults) { CourseLoader(source: $0, directory: root) }
        let course = try await wait(app)
        guard let descriptor = course.library?.works.first(where: { $0.id == "lib-tukay-pechan-bazary" }) else { fatalError("publication missing work") }
        precondition(descriptor.sha256 == "c2a273ac5aaf02b1ca5f17a66654cc85fe1b81044518ecc51a769a42e5120d8d")
        print("LIVE catalogue R\(course.library!.version) work hash=\(descriptor.sha256)")
        // Same engine used by LibraryShelf.load(_:), through actual URLSession.
        if old {
            do {
                _ = try await app.loadLibraryWork(descriptor: descriptor, course: course, source: app.source)
                fatalError("old build unexpectedly accepted mixed-script original")
            } catch CourseError.invalidContent {
                print("PASS old AppManager entrypoint reproduced invalidContent for exact published body")
            }
            return
        }
        let work = try await app.loadLibraryWork(descriptor: descriptor, course: course, source: app.source)
        let prepared = try await LibraryPreparedWork.prepareAsync(work)
        precondition(work.id == descriptor.id && prepared.layout.paragraphs.count == 195 && work.links.count == 33)
        precondition(prepared.layout.paragraphs.contains { $0.arabic.contains("Пересадка") })
        print("PASS fresh AppManager.loadLibraryWork with real URLSession and reader preparation: 195 paragraphs, 33 links")
        let restarted = AppManager(defaults: defaults) {
            CourseLoader(source: $0, directory: root, fetch: { _ in throw URLError(.notConnectedToInternet) })
        }
        let offline = try await wait(restarted)
        let cached = try await restarted.loadLibraryWork(descriptor: descriptor, course: offline, source: restarted.source)
        precondition(cached == work)
        print("PASS cold restart offline AppManager entrypoint reused exact verified body")
    }
}
