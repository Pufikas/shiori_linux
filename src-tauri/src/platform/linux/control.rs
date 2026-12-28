#[derive(Clone, Copy)]
pub enum Button {
    Left,
    Right,
}

const UNSUPPORTED: &str = "unsupported";

pub fn focus(_h: isize) -> Result<(), String> {
    Err(UNSUPPORTED.into())
}

pub fn click(_h: isize, _x: f64, _y: f64, _button: Button) -> Result<(), String> {
    Err(UNSUPPORTED.into())
}

pub fn wheel(_h: isize, _notches: i32) -> Result<(), String> {
    Err(UNSUPPORTED.into())
}

pub fn press(_h: isize, _name: &str) -> Result<(), String> {
    Err(UNSUPPORTED.into())
}

pub fn hold(_h: isize, _name: &str, _down: bool) -> Result<(), String> {
    Err(UNSUPPORTED.into())
}

pub fn type_text(_h: isize, _text: &str) -> Result<(), String> {
    Err(UNSUPPORTED.into())
}
