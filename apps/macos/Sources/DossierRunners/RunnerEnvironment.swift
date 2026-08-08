import Foundation

/// The environment a runner is given.
///
/// **Composed by allowlist, never inherited.** A research run driven through a
/// CLI inherits whatever the app's own environment happens to hold, and this app's
/// environment will hold provider API keys. Passing them through would hand a
/// user's Gemini key to Cursor's binary for no reason, and — in one measured case
/// — would silently change who pays.
public enum RunnerEnvironment {
    /// What a CLI genuinely needs to run: where to find its own tooling, who it is,
    /// where to write temporary files, and how to talk TLS.
    public static let allowedKeys: Set<String> = [
        "PATH", "HOME", "USER", "LOGNAME", "SHELL", "TMPDIR",
        "LANG", "LC_ALL", "LC_CTYPE", "TERM",
        "SSL_CERT_FILE", "SSL_CERT_DIR", "NODE_EXTRA_CA_CERTS",
    ]

    /// Keys removed for a specific runner even if they somehow survived the
    /// allowlist. Belt and braces: the allowlist already excludes these, and this
    /// second pass is what stops a future widening of the allowlist from silently
    /// re-introducing the billing bug.
    public static func deniedKeys(for descriptor: RunnerDescriptor) -> Set<String> {
        switch descriptor.id {
        case .claudeOpus, .claudeSonnet:
            // The engine measured it: this variable outranks the subscription and
            // is used unconditionally in `-p` mode, converting every call to
            // per-token billing. This feature's whole routing rule is that a
            // subscription already paid for beats a metered balance; leaving this
            // in the environment would quietly invert it.
            return ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL"]
        default:
            return []
        }
    }

    public static func compose(
        for descriptor: RunnerDescriptor,
        ambient: [String: String] = ProcessInfo.processInfo.environment
    ) -> [String: String] {
        let denied = deniedKeys(for: descriptor)
        return ambient.filter { allowedKeys.contains($0.key) && !denied.contains($0.key) }
    }
}
