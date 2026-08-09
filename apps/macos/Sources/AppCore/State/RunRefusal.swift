import Foundation

/// A run that was refused **before spend**, with everything the card needs.
///
/// ## Why this is a value and not a sentence
///
/// The macOS mock's `#blocked` card names the provider whose limit to raise and
/// the date the period resets. Neither survives being rendered into prose, and
/// this codebase's standing rule is that nothing reconstructs a sentence from a
/// code — `SpendRefusal`'s own doc comment says so, and `RefusalBridge` exists
/// because asking one of our own strings to classify itself is not analysis.
///
/// So the parts travel. `headline` and `detail` are produced once, by
/// `BudgetGuard`, and carried verbatim; `providerId` is what routes *Raise the
/// limit* to the right editor; `resetLabel` is what *Wait until 1 Sep* says.
///
/// ## It carries no cost of its own
///
/// The only money in it is inside `detail`, which `BudgetGuard` built from both
/// ends of the band through `Money.format`. There is no field here a surface
/// could harden into a quote, which is the same guarantee `CostBand` gives by
/// having no exact-value initialiser.
public struct RunRefusal: Codable, Equatable, Sendable {
    /// *"This run would exceed the OpenAI budget"* — `BudgetGuard.headline`.
    public var headline: String
    /// *"Estimated $3–7; $0.00 of $25.00 remains this period. Nothing has been
    /// charged."* — `SpendRefusal.message`, verbatim.
    public var detail: String
    /// `"openai"`. What `Raise the limit` opens.
    public var providerId: String
    public var providerLabel: String
    /// `"1 Sep"`. Empty when the writer could not name the period, in which case
    /// the third way out is not offered rather than being offered against a date
    /// nobody computed.
    public var resetLabel: String

    public init(
        headline: String,
        detail: String,
        providerId: String,
        providerLabel: String,
        resetLabel: String
    ) {
        self.headline = headline
        self.detail = detail
        self.providerId = providerId
        self.providerLabel = providerLabel
        self.resetLabel = resetLabel
    }

    /// Field by field, for the reason `StatusSnapshot.Run` is decoded that way: a
    /// document written by a build with one field fewer must degrade to a missing
    /// value rather than to a throw that blanks the whole snapshot.
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        headline = try c.decodeIfPresent(String.self, forKey: .headline) ?? ""
        detail = try c.decodeIfPresent(String.self, forKey: .detail) ?? ""
        providerId = try c.decodeIfPresent(String.self, forKey: .providerId) ?? ""
        providerLabel = try c.decodeIfPresent(String.self, forKey: .providerLabel) ?? ""
        resetLabel = try c.decodeIfPresent(String.self, forKey: .resetLabel) ?? ""
    }
}
