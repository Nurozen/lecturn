import Darwin
import Foundation

/// Capture-only (not for merge), the same file on both sides: tells the Mac outside whether the app is alive.
/// Two timers leave a time stamp, one on the main queue and one in JavaScript. A queue of its own writes their ages
/// twice a second to Library/Caches/CaptureF9Beat, so a blocked UI thread, blocked JavaScript and a Mac that runs
/// nothing at all can be told apart. Works without Metro and in a release build.
final class CaptureF9Beat: @unchecked Sendable {
  static let shared = CaptureF9Beat()

  private let lock = NSLock()
  private let queue = DispatchQueue(label: "capture.f9.beat", qos: .userInteractive)
  private let folder = NSHomeDirectory() + "/Library/Caches"
  private var mainAt = 0.0
  private var jsAt = 0.0
  private var writtenAt = 0.0
  private var turn = 0
  private var timers: [DispatchSourceTimer] = []

  private func now() -> Double { Date().timeIntervalSince1970 * 1000 }

  func jsTick() {
    lock.lock()
    jsAt = now()
    let first = timers.isEmpty
    if first {
      mainAt = jsAt
      writtenAt = jsAt
      let main = DispatchSource.makeTimerSource(queue: .main)
      main.schedule(deadline: .now(), repeating: .milliseconds(200))
      main.setEventHandler { [weak self] in
        guard let self else { return }
        self.lock.lock()
        self.mainAt = self.now()
        self.lock.unlock()
      }
      let writer = DispatchSource.makeTimerSource(queue: queue)
      writer.schedule(deadline: .now() + .milliseconds(500), repeating: .milliseconds(500))
      writer.setEventHandler { [weak self] in self?.write() }
      timers = [main, writer]
    }
    let started = timers
    lock.unlock()
    if first { started.forEach { $0.resume() } }
  }

  /// A line of the app's own log that names a lost or renewed connection.
  func note(_ text: String) {
    queue.async { self.append("LOG \(text.replacingOccurrences(of: "\n", with: " "))") }
  }

  private func write() {
    let at = now()
    lock.lock()
    let main = at - mainAt
    let js = at - jsAt
    lock.unlock()
    let own = at - writtenAt - 500
    writtenAt = at
    turn += 1
    let line = String(format: "main=%.0f js=%.0f own=%.0f mb=%.0f", main, js, max(own, 0), footprint())
    try? "\(Int(at)) \(line)".write(toFile: folder + "/CaptureF9Beat", atomically: false, encoding: .utf8)
    if main > 1000 || js > 1000 || own > 1000 || turn % 10 == 1 { append(line) }
  }

  private func append(_ line: String) {
    let path = folder + "/CaptureF9Log"
    let data = Data("\(Int(now())) \(line)\n".utf8)
    if let file = FileHandle(forWritingAtPath: path) {
      file.seekToEndOfFile()
      file.write(data)
      file.closeFile()
    } else {
      FileManager.default.createFile(atPath: path, contents: data)
    }
  }

  private func footprint() -> Double {
    var info = task_vm_info_data_t()
    var count = mach_msg_type_number_t(MemoryLayout<task_vm_info_data_t>.size / MemoryLayout<natural_t>.size)
    let result = withUnsafeMutablePointer(to: &info) { pointer in
      pointer.withMemoryRebound(to: integer_t.self, capacity: Int(count)) {
        task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), $0, &count)
      }
    }
    return result == KERN_SUCCESS ? Double(info.phys_footprint) / 1_048_576 : -1
  }
}
