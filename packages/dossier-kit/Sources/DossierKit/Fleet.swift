import Foundation

/// A phone is not a lesser Mac; the web mock lists one as
/// `dispatches only · no keys held`. The asymmetry is the product's shape, so
/// it is modelled rather than papered over.
public enum DeviceKind: String, Codable, Sendable, CaseIterable {
    case mac, ios, ipados, web
}

public struct DeviceCapabilities: Sendable, Equatable {
    /// Can execute a research run.
    public let acceptsWork: Bool
    /// Holds provider API keys and the per-key budgets.
    public let holdsKeys: Bool
}

public extension DeviceKind {
    var capabilities: DeviceCapabilities {
        switch self {
        case .mac: DeviceCapabilities(acceptsWork: true, holdsKeys: true)
        case .ios, .ipados, .web: DeviceCapabilities(acceptsWork: false, holdsKeys: false)
        }
    }
}

/// The wire shape `apps/api` returns, decoded.
///
/// Epoch milliseconds rather than `Date` on the wire because that is what the
/// TypeScript contract carries; converting at the boundary keeps one
/// representation on each side instead of a format both have to agree about.
public struct Device: Codable, Sendable, Equatable, Identifiable {
    public let id: String
    public let kind: DeviceKind
    public let name: String
    public let lastSeenAtMillis: Int?
    public let pairedAtMillis: Int
    public let keyCount: Int
    public let signedInRunners: Int
    public let runningCount: Int
    public let isSelf: Bool

    enum CodingKeys: String, CodingKey {
        case id, kind, name, keyCount, signedInRunners, runningCount, isSelf
        case lastSeenAtMillis = "lastSeenAt"
        case pairedAtMillis = "pairedAt"
    }

    public var lastSeenAt: Date? {
        lastSeenAtMillis.map { Date(timeIntervalSince1970: Double($0) / 1000) }
    }

    public var pairedAt: Date {
        Date(timeIntervalSince1970: Double(pairedAtMillis) / 1000)
    }

    public init(
        id: String, kind: DeviceKind, name: String,
        lastSeenAtMillis: Int?, pairedAtMillis: Int,
        keyCount: Int, signedInRunners: Int, runningCount: Int, isSelf: Bool
    ) {
        self.id = id
        self.kind = kind
        self.name = name
        self.lastSeenAtMillis = lastSeenAtMillis
        self.pairedAtMillis = pairedAtMillis
        self.keyCount = keyCount
        self.signedInRunners = signedInRunners
        self.runningCount = runningCount
        self.isSelf = isSelf
    }
}

/// A cost band, never a quote (DESIGN.md §7).
public struct CostBand: Codable, Sendable, Equatable {
    public let lowUsd: Double
    public let highUsd: Double

    public init(lowUsd: Double, highUsd: Double) {
        self.lowUsd = lowUsd
        self.highUsd = highUsd
    }

    /// `~$1–3`, with an en dash, exactly as every mock writes it.
    public var formatted: String {
        "~$\(trim(lowUsd))–\(trim(highUsd))"
    }

    private func trim(_ value: Double) -> String {
        value == value.rounded() ? String(Int(value)) : String(value)
    }
}

/// Cloud is derived from the account's entitlement, not a paired device: never
/// paired, never unpaired, always reachable for a subscriber.
public struct CloudEntry: Codable, Sendable, Equatable {
    public let available: Bool
    /// Why it cannot take work, when it cannot. Stated, never blank.
    public let unavailableReason: String?
    public let costBand: CostBand

    public init(available: Bool, unavailableReason: String?, costBand: CostBand) {
        self.available = available
        self.unavailableReason = unavailableReason
        self.costBand = costBand
    }
}

public struct Fleet: Codable, Sendable, Equatable {
    public let fleetId: String
    public let devices: [Device]
    public let cloud: CloudEntry
    /// Server clock at read time. Clients render relative times against this.
    public let nowMillis: Int

    enum CodingKeys: String, CodingKey {
        case fleetId, devices, cloud
        case nowMillis = "now"
    }

    public var now: Date { Date(timeIntervalSince1970: Double(nowMillis) / 1000) }

    public init(fleetId: String, devices: [Device], cloud: CloudEntry, nowMillis: Int) {
        self.fleetId = fleetId
        self.devices = devices
        self.cloud = cloud
        self.nowMillis = nowMillis
    }

    /// `4 paired · 2 can take work` — the header count.
    public var summary: String {
        let canWork = devices.filter {
            $0.kind.capabilities.acceptsWork && isReachable(lastSeenAt: $0.lastSeenAt, now: now)
        }.count
        return "\(devices.count) paired · \(canWork) can take work"
    }
}

/// The dot in the device row. `live` is the pulsing one; there is no bar.
public enum DeviceDotState: String, Sendable, Equatable {
    case live, ok, off
}

public extension Device {
    func dotState(at now: Date) -> DeviceDotState {
        guard isReachable(lastSeenAt: lastSeenAt, now: now) else { return .off }
        return runningCount > 0 ? .live : .ok
    }
}

/// The three densities the mocks draw.
public enum RowDensity: Sendable {
    /// web `/devices`: `4 keys · 4 CLIs signed in · 2 running · answered 4s ago`
    case full
    /// macOS window: `4 keys · 4 CLIs signed in · 2 running`
    case window
    /// iPhone: `4 keys · 2 running`
    case compact
}

/// `3s ago`, `4m ago`, `2h ago`, `3 days ago` — the mocks' own phrasing.
public func formatAgo(_ interval: TimeInterval) -> String {
    let seconds = max(0, Int(interval))
    if seconds < 60 { return "\(seconds)s ago" }
    let minutes = seconds / 60
    if minutes < 60 { return "\(minutes)m ago" }
    let hours = minutes / 60
    if hours < 24 { return "\(hours)h ago" }
    let days = hours / 24
    return "\(days) \(days == 1 ? "day" : "days") ago"
}

private let monthNames = ["Jan", "Feb", "Mar", "Apr", "May", "Jun",
                          "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]

/// `2 Aug`. Hand-built rather than `DateFormatter` so the Mac and the browser
/// render the same string regardless of locale — the fleet is read side by side
/// on two screens, and the two disagreeing about a date is the kind of small
/// wrongness that makes a product feel unreliable.
public func formatPairedDate(_ date: Date) -> String {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = TimeZone(identifier: "UTC") ?? .gmt
    let parts = calendar.dateComponents([.day, .month], from: date)
    let month = monthNames[(parts.month ?? 1) - 1]
    return "\(parts.day ?? 1) \(month)"
}

public extension Device {
    /// The mono detail line, built once so three surfaces cannot disagree about
    /// the same machine.
    func detail(at now: Date, density: RowDensity) -> String {
        guard isReachable(lastSeenAt: lastSeenAt, now: now) else {
            let seen = lastSeenAt.map { "last seen \(formatAgo(now.timeIntervalSince($0)))" }
                ?? "never seen"
            // The phone drops the word: at 393pt the dimming and the `Asleep`
            // chip already carry it, and the mock writes only `last seen 3 days ago`.
            return density == .compact ? seen : "unreachable · \(seen)"
        }

        guard kind.capabilities.acceptsWork else {
            // A phone states what it can do rather than what it lacks.
            var parts = ["paired \(formatPairedDate(pairedAt))", "dispatches only"]
            if density == .full { parts.append("no keys held") }
            return parts.joined(separator: " · ")
        }

        var parts = ["\(keyCount) \(keyCount == 1 ? "key" : "keys")"]
        if density != .compact { parts.append("\(signedInRunners) CLIs signed in") }
        parts.append(runningCount > 0 ? "\(runningCount) running" : "idle")
        if density == .full, let lastSeenAt {
            parts.append("answered \(formatAgo(now.timeIntervalSince(lastSeenAt)))")
        }
        return parts.joined(separator: " · ")
    }
}
