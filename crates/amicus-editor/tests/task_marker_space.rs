//! Portable #2953 vectors, separate while hosts adopt the new input hook.
use amicus_editor::{task_marker_space, Range};

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct Case {
    name: String,
    source: String,
    range: Range,
    inserted: String,
    #[serde(default)]
    expect_null: bool,
    expect_source: Option<String>,
    expect_selection: Option<Range>,
}

#[test]
fn task_marker_space_vectors() {
    let cases: Vec<Case> =
        serde_json::from_str(include_str!("task-marker-space-vectors.json")).unwrap();
    for case in cases {
        let result = task_marker_space(&case.source, case.range, &case.inserted);
        if case.expect_null {
            assert!(result.is_none(), "{}: {result:?}", case.name);
        } else {
            let result = result.unwrap_or_else(|| panic!("{} declined", case.name));
            assert_eq!(
                Some(result.new_source),
                case.expect_source,
                "{} source",
                case.name
            );
            assert_eq!(
                Some(result.selection),
                case.expect_selection,
                "{} selection",
                case.name
            );
        }
    }
}
