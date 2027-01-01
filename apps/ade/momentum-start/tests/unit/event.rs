use super::{TOLD, told};

#[test]
fn a_sped_up_push_keeps_its_speed_and_tells_half_its_own_way() {
    let (way, before_speed) = told(-600.0, -400.0);
    assert!((way - -400.0 * TOLD).abs() < 1e-9);
    assert!((way / before_speed - 1.5).abs() < 1e-9);
}

#[test]
fn an_event_without_a_way_tells_none() {
    assert_eq!(told(0.0, 0.0), (0.0, 0.0));
}
