import Foundation
import AppCore

/// What the host has to tell somebody, held between ticks.
///
/// `RunHost.TickReport` has carried refusals and suppressed progress reports
/// since each was written, and the only caller of `tick` discarded both. This is
/// where they go.
///
/// ## Two lifetimes, because they are two different kinds of fact
///
/// A **suppressed report** is a standing condition — *"This Mac is not paired
/// with a fleet."* It is true now or it is not, it recurs on every tick while its
/// cause holds, and it disappears the instant the cause does. So it is
/// recomputed from the current tick and never latched: nothing has to expire it
/// and no retention window has to be invented.
///
/// A **refusal** is an event. Something a person asked for did not happen, once,
/// and nothing will say so again. So it is latched — for the life of the host
/// process, capped at the five most recent, deduplicated by message. A relaunch
/// clears them, which is a rule a person can hold in their head, and it invents
/// no expiry.
///
/// A `dismissNotice` intent is the honest alternative and is deliberately not
/// built: it is a new kind, a new payload, a new control and a new mock for a
/// state the composer already makes rare, and building it now would be building
/// ahead of evidence. The spec's deferred children carry it.
public final class HostNotices: @unchecked Sendable {

    /// Five. Enough that a person who was away sees what happened, few enough
    /// that a popover does not become a log.
    public static let maximumRefusals = 5

    private let lock = NSLock()
    private var refusals: [String] = []

    public init() {}

    /// Records this tick's refusals and returns the rows to publish, given this
    /// tick's suppressions.
    ///
    /// One call rather than two, because the two halves are published together
    /// and a caller that recorded and then forgot to read would silently drop the
    /// thing this type exists to keep.
    public func rows(refusals newRefusals: [String], suppressed: [String]) -> [StatusSnapshot.Attention] {
        let held: [String] = lock.withLock {
            for message in newRefusals where !refusals.contains(message) {
                refusals.append(message)
            }
            if refusals.count > Self.maximumRefusals {
                refusals.removeFirst(refusals.count - Self.maximumRefusals)
            }
            return refusals
        }

        // Newest first. A person opening the popover is looking for what just
        // happened, and the oldest of five is the least likely answer.
        var rows = held.reversed().enumerated().map { index, message in
            StatusSnapshot.Attention(
                id: "refusal-\(index)",
                kind: .refusal,
                message: message
            )
        }

        // Deduplicated, because two runs suppressed for one reason is one fact
        // about this Mac rather than two things to read. Order is the reporter's.
        var seen = Set<String>()
        for message in suppressed where seen.insert(message).inserted {
            rows.append(StatusSnapshot.Attention(
                id: "suppressed-\(seen.count - 1)",
                kind: .suppressed,
                message: message
            ))
        }

        return rows
    }
}
