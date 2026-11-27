//! Replays the task-marker typing contract shared by Rust and native bindings.
use amicus_editor::{task_marker_space, EditResult, Range};

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct Vector {
    name: String,
    source: String,
    range: Range,
    inserted: String,
    expected: Option<EditResult>,
}

#[test]
fn native_task_marker_vectors_match() {
    let cases: Vec<Vector> =
        serde_json::from_str(include_str!("task_marker_space_vectors.json")).unwrap();
    assert!(cases.len() >= 12);
    for case in cases {
        assert_eq!(
            task_marker_space(&case.source, case.range, &case.inserted),
            case.expected,
            "{}",
            case.name
        );
    }
}
