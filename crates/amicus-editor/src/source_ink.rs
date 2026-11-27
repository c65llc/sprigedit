//! Source ink — the ROLE a highlight class plays, and the ink a role wears at
//! each intensity (design 031 · 6b, ruled suite-wide as 036 · R18, the ledger's
//! `Source ink` row).
//!
//! [`HighlightClass`] is the grammar's answer to "what is this run of
//! characters". This module is the suite's answer to the next two questions:
//! which of 24 [`SourceRole`]s that class plays ([`source_role`]), and what a
//! role is painted with at FULL or QUIET ([`source_ink`]). Both live here,
//! beside the grammar, because 031 · 6 ruled that "the token → role map is a
//! shared decision beside the grammar — it must not be six copies" and R18 that
//! "Android's `SourceRole` is lifted into the core beside `HighlightClass` so all
//! five homes classify identically". Before #2816 every home kept its own
//! table; Android's was the origin and the others had drifted from it cell by
//! cell.
//!
//! **Names, not colours.** A [`SourceInkStyle`] names a Daylight ROLE token
//! ([`InkToken`], [`WashToken`]); each home resolves the name against its own
//! theme, which is where the per-app accent and the light/dark ramp come in.
//! A hex here would be a copy of a token, and the ledger's
//! `Token values in comments` row says why that always rots.
//!
//! **Totality is the compiler's.** Both functions are `match`es with no
//! wildcard arm, so a class the grammar grows, or a role this module grows,
//! fails `cargo build` until somebody decides what it looks like — 031 · 6b's
//! "a new class with no mapping is a failure, not a silent fallthrough".
//! [`highlight_classes`] and [`source_roles`] hand every home the complete
//! lists, so a home that walks the table (a test, a settings preview) never
//! keeps a hand-written list of its own.

use crate::HighlightClass;
use serde::{Deserialize, Serialize};

/// What a markdown token IS, independent of what colour it gets (031 · 6b).
///
/// The intensity a reader chose and the theme they are in decide the paint;
/// this decides the meaning. Kept apart from [`HighlightClass`] because they
/// change for different reasons — a new grammar class is not necessarily a new
/// role (twelve delimiter classes are one [`SourceRole::Marker`]), and a
/// palette re-tune is neither.
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Hash, Debug)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ffi", derive(uniffi::Enum))]
#[cfg_attr(feature = "wasm", derive(tsify_next::Tsify))]
#[cfg_attr(feature = "wasm", tsify(into_wasm_abi, from_wasm_abi))]
pub enum SourceRole {
    /// An ATX heading's `#` run.
    HeadingMarker,
    /// A heading's words.
    HeadingText,
    /// Strong text.
    Bold,
    /// Emphasised text.
    Italic,
    /// Struck-through text.
    Strike,
    /// A link's or wikilink's visible label (and a wikilink's target id).
    LinkLabel,
    /// A link's destination.
    LinkUrl,
    /// A code-fence line, language tag included.
    FenceDelimiter,
    /// Code — fenced body or inline; the grammar emits one class for both.
    Code,
    /// A block-quote `>`.
    QuoteMark,
    /// Block-quote words.
    QuoteText,
    /// A list bullet or ordinal.
    ListMarker,
    /// A horizontal rule.
    Rule,
    /// A table pipe or separator row.
    TableDelimiter,
    /// Table cell text, header row included.
    TableCell,
    /// An inline `#hashtag`.
    Tag,
    /// `==highlighted==` words.
    Mark,
    /// Superscript or subscript notation.
    Superscript,
    /// A `[^label]` footnote reference.
    Footnote,
    /// A frontmatter key.
    FrontmatterKey,
    /// A frontmatter value.
    FrontmatterValue,
    /// TeX between math delimiters.
    Math,
    /// Every delimiter that only ever recedes: emphasis, strike, inline-code,
    /// mark and math delimiters, link and wikilink brackets, the frontmatter
    /// fence and a footnote definition's opening `[^label]:`.
    Marker,
    /// Plain prose.
    Body,
}

/// How much colour Source carries — a reader's setting,
/// `edit.settings.sourceHighlighting` on every home (036 · R18).
///
/// Named `SourceIntensity` rather than the homes' own `SourceHighlighting`
/// because Apple's and Windows' settings enums already hold that name (with a
/// persisted wire id the generated enum cannot carry); each home maps its
/// setting onto this at the call.
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Hash, Debug)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ffi", derive(uniffi::Enum))]
#[cfg_attr(feature = "wasm", derive(tsify_next::Tsify))]
#[cfg_attr(feature = "wasm", tsify(into_wasm_abi, from_wasm_abi))]
pub enum SourceIntensity {
    /// Every role tinted from the `--label-*` family. The default.
    Full,
    /// Markers recede, structure a reader still needs to FIND stays legible,
    /// and prose reads as prose.
    Quiet,
}

/// A Daylight ink role, by NAME. Each home resolves it against its own theme:
/// `fg` is the web's `--ink`, `accent` the web's `--accent-ink` (the accent as
/// TEXT, 022 · 1f), `hashtagFg` the web's `--hashtag-ink`.
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Hash, Debug)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ffi", derive(uniffi::Enum))]
#[cfg_attr(feature = "wasm", derive(tsify_next::Tsify))]
#[cfg_attr(feature = "wasm", tsify(into_wasm_abi, from_wasm_abi))]
pub enum InkToken {
    /// Body ink.
    Fg,
    /// Secondary ink.
    FgMuted,
    /// Receding ink — the colour of a marker.
    FgFaint,
    /// The app accent, as text.
    Accent,
    /// Link ink.
    Link,
    /// The suite-wide hashtag ink.
    HashtagFg,
    /// `--label-amber`.
    LabelAmber,
    /// `--label-blue`.
    LabelBlue,
    /// `--label-clay`.
    LabelClay,
    /// `--label-moss`.
    LabelMoss,
    /// `--label-plum`.
    LabelPlum,
    /// `--label-slate`.
    LabelSlate,
    /// `--label-teal`.
    LabelTeal,
}

/// A wash BEHIND a span, by name. One today: the reader's-pen highlight.
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Hash, Debug)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ffi", derive(uniffi::Enum))]
#[cfg_attr(feature = "wasm", derive(tsify_next::Tsify))]
#[cfg_attr(feature = "wasm", tsify(into_wasm_abi, from_wasm_abi))]
pub enum WashToken {
    /// The secondary accent's soft fill (the web names its twin `--data-soft`).
    Accent2Soft,
}

/// What one role is painted with at one intensity.
///
/// The weight rides separately from any face on purpose: Source mode sweeps
/// every run into the mono family at the end, and that sweep MUST preserve
/// this weight — the half of R18 Apple's grey palette got wrong.
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Hash, Debug)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ffi", derive(uniffi::Record))]
#[cfg_attr(feature = "wasm", derive(tsify_next::Tsify))]
#[cfg_attr(feature = "wasm", tsify(into_wasm_abi, from_wasm_abi))]
pub struct SourceInkStyle {
    /// The ink role.
    pub ink: InkToken,
    /// A CSS-scale weight to keep (500 medium, 600 semibold, 700 bold), or
    /// none for the run's own regular weight.
    pub weight: Option<u16>,
    /// Slanted (an oblique where a home ships no italic face).
    pub italic: bool,
    /// Struck through.
    pub strike: bool,
    /// A wash behind the run, or none.
    pub wash: Option<WashToken>,
}

impl SourceInkStyle {
    const fn ink(ink: InkToken) -> Self {
        Self {
            ink,
            weight: None,
            italic: false,
            strike: false,
            wash: None,
        }
    }

    const fn weight(self, weight: u16) -> Self {
        Self {
            weight: Some(weight),
            ..self
        }
    }

    const fn italic(self) -> Self {
        Self {
            italic: true,
            ..self
        }
    }

    const fn strike(self) -> Self {
        Self {
            strike: true,
            ..self
        }
    }

    const fn wash(self, wash: WashToken) -> Self {
        Self {
            wash: Some(wash),
            ..self
        }
    }
}

const MEDIUM: u16 = 500;
const SEMIBOLD: u16 = 600;
const BOLD: u16 = 700;

/// Every [`HighlightClass`], in declaration order — so a home that walks the
/// table never keeps a hand-written list that can lag the grammar.
pub fn highlight_classes() -> Vec<HighlightClass> {
    use HighlightClass as C;
    vec![
        C::HeadingMarker,
        C::HeadingText,
        C::BoldDelimiter,
        C::BoldContent,
        C::ItalicDelimiter,
        C::ItalicContent,
        C::StrikeDelimiter,
        C::StrikeContent,
        C::LinkBracket,
        C::LinkText,
        C::LinkUrl,
        C::WikilinkBracket,
        C::WikilinkTarget,
        C::WikilinkText,
        C::InlineCodeDelimiter,
        C::CodeFence,
        C::CodeContent,
        C::QuoteMarker,
        C::QuoteText,
        C::ListMarker,
        C::HorizontalRule,
        C::TablePipe,
        C::TableSeparator,
        C::TableHeaderCell,
        C::TableCell,
        C::Hashtag,
        C::MarkDelimiter,
        C::HighlightContent,
        C::SuperscriptContent,
        C::SubscriptContent,
        C::FootnoteRef,
        C::FootnoteDefMarker,
        C::FrontmatterFence,
        C::FrontmatterKey,
        C::FrontmatterValue,
        C::MathDelimiter,
        C::MathContent,
        C::BodyText,
    ]
}

/// Every [`SourceRole`], in declaration order.
pub fn source_roles() -> Vec<SourceRole> {
    use SourceRole as R;
    vec![
        R::HeadingMarker,
        R::HeadingText,
        R::Bold,
        R::Italic,
        R::Strike,
        R::LinkLabel,
        R::LinkUrl,
        R::FenceDelimiter,
        R::Code,
        R::QuoteMark,
        R::QuoteText,
        R::ListMarker,
        R::Rule,
        R::TableDelimiter,
        R::TableCell,
        R::Tag,
        R::Mark,
        R::Superscript,
        R::Footnote,
        R::FrontmatterKey,
        R::FrontmatterValue,
        R::Math,
        R::Marker,
        R::Body,
    ]
}

/// The role a grammar class plays. Android's `roleOf` (031 · 6b), lifted.
///
/// **No wildcard arm, deliberately**: a class added to [`HighlightClass`] fails
/// this build until it has a role.
pub fn source_role(kind: HighlightClass) -> SourceRole {
    use HighlightClass as C;
    use SourceRole as R;
    match kind {
        C::HeadingMarker => R::HeadingMarker,
        C::HeadingText => R::HeadingText,
        C::BoldDelimiter
        | C::ItalicDelimiter
        | C::StrikeDelimiter
        | C::InlineCodeDelimiter
        | C::MarkDelimiter
        | C::MathDelimiter
        | C::LinkBracket
        | C::WikilinkBracket
        | C::FrontmatterFence
        | C::FootnoteDefMarker => R::Marker,
        C::BoldContent => R::Bold,
        C::ItalicContent => R::Italic,
        C::StrikeContent => R::Strike,
        C::LinkText | C::WikilinkText | C::WikilinkTarget => R::LinkLabel,
        C::LinkUrl => R::LinkUrl,
        C::CodeFence => R::FenceDelimiter,
        C::CodeContent => R::Code,
        C::QuoteMarker => R::QuoteMark,
        C::QuoteText => R::QuoteText,
        C::ListMarker => R::ListMarker,
        C::HorizontalRule => R::Rule,
        C::TablePipe | C::TableSeparator => R::TableDelimiter,
        C::TableHeaderCell | C::TableCell => R::TableCell,
        C::Hashtag => R::Tag,
        C::HighlightContent => R::Mark,
        C::SuperscriptContent | C::SubscriptContent => R::Superscript,
        C::FootnoteRef => R::Footnote,
        C::FrontmatterKey => R::FrontmatterKey,
        C::FrontmatterValue => R::FrontmatterValue,
        C::MathContent => R::Math,
        C::BodyText => R::Body,
    }
}

/// The ink a role wears at an intensity — Android's `styleFor` (031 · 6b),
/// lifted, with ONE canonical decision it did not carry: at QUIET, heading
/// text keeps its semibold. R18's sentence — "headings and strong keep their
/// weight" — is not qualified by intensity, and Apple, Windows and the web
/// already drew it that way; Android's plain QUIET heading was the outlier.
///
/// **No wildcard arm on either `match`, deliberately** — a role or an
/// intensity added later fails this build until somebody inks it.
pub fn source_ink(role: SourceRole, intensity: SourceIntensity) -> SourceInkStyle {
    use InkToken as I;
    use SourceInkStyle as S;
    use SourceRole as R;
    match intensity {
        SourceIntensity::Quiet => match role {
            // Literal markers recede — the restraint QUIET exists for.
            R::Marker
            | R::FenceDelimiter
            | R::TableDelimiter
            | R::ListMarker
            | R::QuoteMark
            | R::HeadingMarker
            | R::Rule => S::ink(I::FgFaint),
            // Structure a reader still needs to FIND stays legible.
            R::LinkLabel | R::LinkUrl | R::Tag => S::ink(I::Accent),
            // Weight survives — the ruling's own sentence.
            R::Bold => S::ink(I::Fg).weight(BOLD),
            R::Italic => S::ink(I::Fg).italic(),
            R::HeadingText => S::ink(I::Fg).weight(SEMIBOLD),
            // Everything else reads as plain prose.
            R::Strike
            | R::Code
            | R::QuoteText
            | R::TableCell
            | R::Mark
            | R::Superscript
            | R::Footnote
            | R::FrontmatterKey
            | R::FrontmatterValue
            | R::Math
            | R::Body => S::ink(I::Fg),
        },
        SourceIntensity::Full => match role {
            R::HeadingMarker => S::ink(I::Accent).weight(SEMIBOLD),
            R::HeadingText => S::ink(I::Fg).weight(SEMIBOLD),
            R::Bold => S::ink(I::LabelAmber).weight(BOLD),
            R::Italic => S::ink(I::LabelAmber).italic(),
            R::Strike => S::ink(I::FgFaint).strike(),
            R::LinkLabel => S::ink(I::Link),
            R::LinkUrl => S::ink(I::LabelSlate),
            R::Code => S::ink(I::LabelTeal),
            R::FenceDelimiter => S::ink(I::FgFaint),
            R::QuoteMark => S::ink(I::LabelMoss),
            R::QuoteText => S::ink(I::FgMuted).italic(),
            R::ListMarker => S::ink(I::LabelMoss).weight(BOLD),
            R::Rule => S::ink(I::FgFaint),
            R::TableDelimiter => S::ink(I::LabelSlate),
            R::TableCell => S::ink(I::Fg),
            R::Tag => S::ink(I::HashtagFg),
            R::Mark => S::ink(I::Fg).wash(WashToken::Accent2Soft),
            R::Superscript => S::ink(I::LabelPlum),
            R::Footnote => S::ink(I::LabelPlum).weight(MEDIUM),
            R::FrontmatterKey => S::ink(I::LabelClay).weight(MEDIUM),
            R::FrontmatterValue => S::ink(I::FgMuted),
            R::Math => S::ink(I::LabelBlue),
            R::Marker => S::ink(I::FgFaint),
            R::Body => S::ink(I::Fg),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    /// An exhaustive match (no wildcard) giving each class its declaration
    /// index: the compiler fails this when a class is added, and the test below
    /// fails when [`highlight_classes`] has not been taught it.
    fn class_index(kind: HighlightClass) -> usize {
        use HighlightClass as C;
        match kind {
            C::HeadingMarker => 0,
            C::HeadingText => 1,
            C::BoldDelimiter => 2,
            C::BoldContent => 3,
            C::ItalicDelimiter => 4,
            C::ItalicContent => 5,
            C::StrikeDelimiter => 6,
            C::StrikeContent => 7,
            C::LinkBracket => 8,
            C::LinkText => 9,
            C::LinkUrl => 10,
            C::WikilinkBracket => 11,
            C::WikilinkTarget => 12,
            C::WikilinkText => 13,
            C::InlineCodeDelimiter => 14,
            C::CodeFence => 15,
            C::CodeContent => 16,
            C::QuoteMarker => 17,
            C::QuoteText => 18,
            C::ListMarker => 19,
            C::HorizontalRule => 20,
            C::TablePipe => 21,
            C::TableSeparator => 22,
            C::TableHeaderCell => 23,
            C::TableCell => 24,
            C::Hashtag => 25,
            C::MarkDelimiter => 26,
            C::HighlightContent => 27,
            C::SuperscriptContent => 28,
            C::SubscriptContent => 29,
            C::FootnoteRef => 30,
            C::FootnoteDefMarker => 31,
            C::FrontmatterFence => 32,
            C::FrontmatterKey => 33,
            C::FrontmatterValue => 34,
            C::MathDelimiter => 35,
            C::MathContent => 36,
            C::BodyText => 37,
        }
    }

    const CLASS_COUNT: usize = 38;

    fn role_index(role: SourceRole) -> usize {
        use SourceRole as R;
        match role {
            R::HeadingMarker => 0,
            R::HeadingText => 1,
            R::Bold => 2,
            R::Italic => 3,
            R::Strike => 4,
            R::LinkLabel => 5,
            R::LinkUrl => 6,
            R::FenceDelimiter => 7,
            R::Code => 8,
            R::QuoteMark => 9,
            R::QuoteText => 10,
            R::ListMarker => 11,
            R::Rule => 12,
            R::TableDelimiter => 13,
            R::TableCell => 14,
            R::Tag => 15,
            R::Mark => 16,
            R::Superscript => 17,
            R::Footnote => 18,
            R::FrontmatterKey => 19,
            R::FrontmatterValue => 20,
            R::Math => 21,
            R::Marker => 22,
            R::Body => 23,
        }
    }

    const ROLE_COUNT: usize = 24;

    #[test]
    fn the_class_list_is_every_class_once_in_order() {
        let classes = highlight_classes();
        assert_eq!(classes.len(), CLASS_COUNT);
        for (i, kind) in classes.into_iter().enumerate() {
            assert_eq!(class_index(kind), i, "{kind:?} out of place");
        }
    }

    #[test]
    fn the_role_list_is_every_role_once_in_order() {
        let roles = source_roles();
        assert_eq!(roles.len(), ROLE_COUNT);
        for (i, role) in roles.into_iter().enumerate() {
            assert_eq!(role_index(role), i, "{role:?} out of place");
        }
    }

    #[test]
    fn every_role_is_reachable_from_some_class() {
        // A role nothing can return is dead code that reads as capability.
        let reachable: HashSet<SourceRole> =
            highlight_classes().into_iter().map(source_role).collect();
        let all: HashSet<SourceRole> = source_roles().into_iter().collect();
        assert_eq!(reachable, all);
    }

    #[test]
    fn every_role_is_inked_at_both_intensities() {
        for role in source_roles() {
            for intensity in [SourceIntensity::Full, SourceIntensity::Quiet] {
                let ink = source_ink(role, intensity);
                if let Some(weight) = ink.weight {
                    assert!(
                        (100..=900).contains(&weight) && weight % 100 == 0,
                        "{role:?} {intensity:?} weight {weight}"
                    );
                }
            }
        }
    }

    /// 031 · slice 4's test, verbatim in intent: "Bold and italic are
    /// distinguishable from body text by colour, not only by weight and slope."
    /// (Not from EACH OTHER — both amber at FULL is the ruling.)
    #[test]
    fn bold_and_italic_differ_from_body_by_colour_at_full() {
        let ink = |role| source_ink(role, SourceIntensity::Full).ink;
        let body = ink(SourceRole::Body);
        assert_ne!(ink(SourceRole::Bold), body);
        assert_ne!(ink(SourceRole::Italic), body);
    }

    #[test]
    fn the_three_that_once_collapsed_are_apart_at_full() {
        // `#`, `[link](url)` and `#tag` all resolved to `accent` before 031 · 6b.
        let ink = |kind| source_ink(source_role(kind), SourceIntensity::Full).ink;
        let heading = ink(HighlightClass::HeadingMarker);
        let link = ink(HighlightClass::LinkText);
        let tag = ink(HighlightClass::Hashtag);
        assert_ne!(heading, link);
        assert_ne!(link, tag);
        assert_ne!(heading, tag);
    }

    #[test]
    fn headings_and_strong_keep_their_weight_at_both_intensities() {
        for intensity in [SourceIntensity::Full, SourceIntensity::Quiet] {
            assert_eq!(
                source_ink(SourceRole::HeadingText, intensity).weight,
                Some(SEMIBOLD)
            );
            assert_eq!(source_ink(SourceRole::Bold, intensity).weight, Some(BOLD));
            assert!(source_ink(SourceRole::Italic, intensity).italic);
        }
    }

    #[test]
    fn quiet_still_separates_markers_from_prose() {
        let q = |role| source_ink(role, SourceIntensity::Quiet).ink;
        assert_ne!(q(SourceRole::Marker), q(SourceRole::Body));
    }

    /// The role map, pinned whole — Android's `roleOf`, class for class.
    #[test]
    fn the_role_map_is_pinned() {
        use HighlightClass as C;
        use SourceRole as R;
        let expected: [(HighlightClass, SourceRole); CLASS_COUNT] = [
            (C::HeadingMarker, R::HeadingMarker),
            (C::HeadingText, R::HeadingText),
            (C::BoldDelimiter, R::Marker),
            (C::BoldContent, R::Bold),
            (C::ItalicDelimiter, R::Marker),
            (C::ItalicContent, R::Italic),
            (C::StrikeDelimiter, R::Marker),
            (C::StrikeContent, R::Strike),
            (C::LinkBracket, R::Marker),
            (C::LinkText, R::LinkLabel),
            (C::LinkUrl, R::LinkUrl),
            (C::WikilinkBracket, R::Marker),
            (C::WikilinkTarget, R::LinkLabel),
            (C::WikilinkText, R::LinkLabel),
            (C::InlineCodeDelimiter, R::Marker),
            (C::CodeFence, R::FenceDelimiter),
            (C::CodeContent, R::Code),
            (C::QuoteMarker, R::QuoteMark),
            (C::QuoteText, R::QuoteText),
            (C::ListMarker, R::ListMarker),
            (C::HorizontalRule, R::Rule),
            (C::TablePipe, R::TableDelimiter),
            (C::TableSeparator, R::TableDelimiter),
            (C::TableHeaderCell, R::TableCell),
            (C::TableCell, R::TableCell),
            (C::Hashtag, R::Tag),
            (C::MarkDelimiter, R::Marker),
            (C::HighlightContent, R::Mark),
            (C::SuperscriptContent, R::Superscript),
            (C::SubscriptContent, R::Superscript),
            (C::FootnoteRef, R::Footnote),
            (C::FootnoteDefMarker, R::Marker),
            (C::FrontmatterFence, R::Marker),
            (C::FrontmatterKey, R::FrontmatterKey),
            (C::FrontmatterValue, R::FrontmatterValue),
            (C::MathDelimiter, R::Marker),
            (C::MathContent, R::Math),
            (C::BodyText, R::Body),
        ];
        for (kind, role) in expected {
            assert_eq!(source_role(kind), role, "{kind:?}");
        }
    }

    /// The ink table, pinned whole at both intensities: (role, FULL, QUIET).
    #[test]
    fn the_ink_table_is_pinned() {
        use InkToken as I;
        use SourceInkStyle as S;
        use SourceRole as R;
        let plain = |i| S::ink(i);
        let expected: [(SourceRole, SourceInkStyle, SourceInkStyle); ROLE_COUNT] = [
            (
                R::HeadingMarker,
                S::ink(I::Accent).weight(SEMIBOLD),
                plain(I::FgFaint),
            ),
            (
                R::HeadingText,
                S::ink(I::Fg).weight(SEMIBOLD),
                S::ink(I::Fg).weight(SEMIBOLD),
            ),
            (
                R::Bold,
                S::ink(I::LabelAmber).weight(BOLD),
                S::ink(I::Fg).weight(BOLD),
            ),
            (
                R::Italic,
                S::ink(I::LabelAmber).italic(),
                S::ink(I::Fg).italic(),
            ),
            (R::Strike, S::ink(I::FgFaint).strike(), plain(I::Fg)),
            (R::LinkLabel, plain(I::Link), plain(I::Accent)),
            (R::LinkUrl, plain(I::LabelSlate), plain(I::Accent)),
            (R::FenceDelimiter, plain(I::FgFaint), plain(I::FgFaint)),
            (R::Code, plain(I::LabelTeal), plain(I::Fg)),
            (R::QuoteMark, plain(I::LabelMoss), plain(I::FgFaint)),
            (R::QuoteText, S::ink(I::FgMuted).italic(), plain(I::Fg)),
            (
                R::ListMarker,
                S::ink(I::LabelMoss).weight(BOLD),
                plain(I::FgFaint),
            ),
            (R::Rule, plain(I::FgFaint), plain(I::FgFaint)),
            (R::TableDelimiter, plain(I::LabelSlate), plain(I::FgFaint)),
            (R::TableCell, plain(I::Fg), plain(I::Fg)),
            (R::Tag, plain(I::HashtagFg), plain(I::Accent)),
            (
                R::Mark,
                S::ink(I::Fg).wash(WashToken::Accent2Soft),
                plain(I::Fg),
            ),
            (R::Superscript, plain(I::LabelPlum), plain(I::Fg)),
            (
                R::Footnote,
                S::ink(I::LabelPlum).weight(MEDIUM),
                plain(I::Fg),
            ),
            (
                R::FrontmatterKey,
                S::ink(I::LabelClay).weight(MEDIUM),
                plain(I::Fg),
            ),
            (R::FrontmatterValue, plain(I::FgMuted), plain(I::Fg)),
            (R::Math, plain(I::LabelBlue), plain(I::Fg)),
            (R::Marker, plain(I::FgFaint), plain(I::FgFaint)),
            (R::Body, plain(I::Fg), plain(I::Fg)),
        ];
        for (role, full, quiet) in expected {
            assert_eq!(
                source_ink(role, SourceIntensity::Full),
                full,
                "{role:?} FULL"
            );
            assert_eq!(
                source_ink(role, SourceIntensity::Quiet),
                quiet,
                "{role:?} QUIET"
            );
        }
    }
}
