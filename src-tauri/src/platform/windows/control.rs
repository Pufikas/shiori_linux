use std::ffi::c_void;
use std::thread::sleep;
use std::time::Duration;

use windows::Win32::Foundation::HWND;
use windows::Win32::System::Threading::{AttachThreadInput, GetCurrentThreadId};
use windows::Win32::UI::Input::KeyboardAndMouse::{
    MapVirtualKeyW, SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, INPUT_MOUSE, KEYBDINPUT, KEYBD_EVENT_FLAGS,
    KEYEVENTF_EXTENDEDKEY, KEYEVENTF_KEYUP, KEYEVENTF_UNICODE, MAPVK_VK_TO_VSC, MOUSEEVENTF_ABSOLUTE,
    MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP, MOUSEEVENTF_MOVE, MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP,
    MOUSEEVENTF_VIRTUALDESK, MOUSEEVENTF_WHEEL, MOUSEINPUT, MOUSE_EVENT_FLAGS, VIRTUAL_KEY,
};
use windows::Win32::UI::WindowsAndMessaging::{
    BringWindowToTop, GetAncestor, GetForegroundWindow, GetWindowThreadProcessId, IsIconic, IsWindow,
    PeekMessageW, SetForegroundWindow, ShowWindow, SwitchToThisWindow, GA_ROOT, MSG, PM_NOREMOVE, SW_RESTORE,
};

use super::capture::client_rect_on_screen;

#[derive(Clone, Copy)]
pub enum Button {
    Left,
    Right,
}

fn hwnd(h: isize) -> HWND {
    HWND(h as *mut c_void)
}

fn root(h: isize) -> HWND {
    let top = unsafe { GetAncestor(hwnd(h), GA_ROOT) };
    if top.0.is_null() {
        hwnd(h)
    } else {
        top
    }
}

fn in_front(top: HWND) -> bool {
    let front = unsafe { GetForegroundWindow() };
    !front.0.is_null() && (front == top || unsafe { GetAncestor(front, GA_ROOT) } == top)
}

pub fn focus(h: isize) -> Result<(), String> {
    unsafe {
        if h == 0 || !IsWindow(Some(hwnd(h))).as_bool() {
            return Err("nogame".into());
        }
        let top = root(h);
        if IsIconic(top).as_bool() {
            let _ = ShowWindow(top, SW_RESTORE);
            sleep(Duration::from_millis(300));
        }
        if in_front(top) {
            return Ok(());
        }
        let mut msg = MSG::default();
        let _ = PeekMessageW(&mut msg, None, 0, 0, PM_NOREMOVE);
        let me = GetCurrentThreadId();
        let front = GetWindowThreadProcessId(GetForegroundWindow(), None);
        let attached = front != 0 && front != me && AttachThreadInput(me, front, true).as_bool();
        let _ = BringWindowToTop(top);
        let _ = SetForegroundWindow(top);
        if attached {
            let _ = AttachThreadInput(me, front, false);
        }
        if !in_front(top) {
            SwitchToThisWindow(top, true);
        }
        for _ in 0..10 {
            if in_front(top) {
                sleep(Duration::from_millis(40));
                return Ok(());
            }
            sleep(Duration::from_millis(30));
        }
    }
    Err("focus".into())
}

fn point(h: isize, x: f64, y: f64) -> Option<(i32, i32)> {
    let area = client_rect_on_screen(h);
    let (w, hgt) = (area.right - area.left, area.bottom - area.top);
    if w < 1 || hgt < 1 {
        return None;
    }
    let at = |start: i32, size: i32, t: f64| start + (t.clamp(0.0, 1.0) * f64::from(size - 1)).round() as i32;
    Some((at(area.left, w, x), at(area.top, hgt, y)))
}

fn inside(h: isize) -> bool {
    let area = client_rect_on_screen(h);
    super::desktop::cursor_pos()
        .is_some_and(|(x, y)| x >= area.left && x < area.right && y >= area.top && y < area.bottom)
}

fn send(inputs: &[INPUT]) -> Result<(), String> {
    let sent = unsafe { SendInput(inputs, std::mem::size_of::<INPUT>() as i32) };
    if sent as usize == inputs.len() {
        Ok(())
    } else {
        Err("blocked".into())
    }
}

const PLACED: MOUSE_EVENT_FLAGS =
    MOUSE_EVENT_FLAGS(MOUSEEVENTF_MOVE.0 | MOUSEEVENTF_ABSOLUTE.0 | MOUSEEVENTF_VIRTUALDESK.0);

fn absolute((x, y): (i32, i32)) -> (i32, i32) {
    let (left, top, width, height) = super::desktop::virtual_screen();
    let scale = |v: i32, start: i32, size: i32| ((f64::from(v - start) + 0.5) * 65536.0 / f64::from(size.max(1))) as i32;
    (scale(x, left, width), scale(y, top, height))
}

fn mouse(flags: MOUSE_EVENT_FLAGS, data: i32, (dx, dy): (i32, i32)) -> INPUT {
    INPUT {
        r#type: INPUT_MOUSE,
        Anonymous: INPUT_0 {
            mi: MOUSEINPUT {
                dx,
                dy,
                mouseData: data as u32,
                dwFlags: flags,
                time: 0,
                dwExtraInfo: 0,
            },
        },
    }
}

fn keyboard(vk: u16, scan: u16, flags: KEYBD_EVENT_FLAGS) -> INPUT {
    INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT {
                wVk: VIRTUAL_KEY(vk),
                wScan: scan,
                dwFlags: flags,
                time: 0,
                dwExtraInfo: 0,
            },
        },
    }
}

fn key(vk: u16, extended: bool, up: bool) -> INPUT {
    let scan = unsafe { MapVirtualKeyW(u32::from(vk), MAPVK_VK_TO_VSC) } as u16;
    let mut flags = KEYBD_EVENT_FLAGS(0);
    if extended {
        flags |= KEYEVENTF_EXTENDEDKEY;
    }
    if up {
        flags |= KEYEVENTF_KEYUP;
    }
    keyboard(vk, scan, flags)
}

pub fn key_code(name: &str) -> Option<(u16, bool)> {
    Some(match name {
        "enter" => (0x0D, false),
        "space" => (0x20, false),
        "escape" => (0x1B, false),
        "ctrl" => (0x11, false),
        "shift" => (0x10, false),
        "tab" => (0x09, false),
        "backspace" => (0x08, false),
        "up" => (0x26, true),
        "down" => (0x28, true),
        "left" => (0x25, true),
        "right" => (0x27, true),
        "pageup" => (0x21, true),
        "pagedown" => (0x22, true),
        "home" => (0x24, true),
        "end" => (0x23, true),
        "delete" => (0x2E, true),
        _ => {
            if let Some(n) = name.strip_prefix('f').and_then(|n| n.parse::<u16>().ok()) {
                return (1..=12).contains(&n).then_some((0x6F + n, false));
            }
            let mut chars = name.chars();
            match (chars.next(), chars.next()) {
                (Some(c), None) if c.is_ascii_alphanumeric() => (c.to_ascii_uppercase() as u16, false),
                _ => return None,
            }
        }
    })
}

pub fn click(h: isize, x: f64, y: f64, button: Button) -> Result<(), String> {
    focus(h)?;
    let spot = absolute(point(h, x, y).ok_or("nogame")?);
    let (down, up) = match button {
        Button::Left => (MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP),
        Button::Right => (MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP),
    };
    send(&[mouse(PLACED, 0, spot)])?;
    sleep(Duration::from_millis(30));
    send(&[mouse(MOUSE_EVENT_FLAGS(PLACED.0 | down.0), 0, spot)])?;
    sleep(Duration::from_millis(45));
    send(&[mouse(MOUSE_EVENT_FLAGS(PLACED.0 | up.0), 0, spot)])
}

pub fn wheel(h: isize, notches: i32) -> Result<(), String> {
    focus(h)?;
    if !inside(h) {
        send(&[mouse(PLACED, 0, absolute(point(h, 0.5, 0.5).ok_or("nogame")?))])?;
        sleep(Duration::from_millis(30));
    }
    for _ in 0..notches.unsigned_abs().min(10) {
        send(&[mouse(MOUSEEVENTF_WHEEL, 120 * notches.signum(), (0, 0))])?;
        sleep(Duration::from_millis(35));
    }
    Ok(())
}

pub fn press(h: isize, name: &str) -> Result<(), String> {
    let (vk, extended) = key_code(name).ok_or("bad")?;
    focus(h)?;
    send(&[key(vk, extended, false)])?;
    sleep(Duration::from_millis(40));
    send(&[key(vk, extended, true)])
}

pub fn hold(h: isize, name: &str, down: bool) -> Result<(), String> {
    let (vk, extended) = key_code(name).ok_or("bad")?;
    if down {
        focus(h)?;
    }
    send(&[key(vk, extended, !down)])
}

pub fn type_text(h: isize, text: &str) -> Result<(), String> {
    focus(h)?;
    for ch in text.chars().take(200) {
        if ch == '\n' {
            send(&[key(0x0D, false, false), key(0x0D, false, true)])?;
        } else {
            let mut units = [0u16; 2];
            for unit in ch.encode_utf16(&mut units) {
                send(&[
                    keyboard(0, *unit, KEYEVENTF_UNICODE),
                    keyboard(0, *unit, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP),
                ])?;
            }
        }
        sleep(Duration::from_millis(12));
    }
    Ok(())
}
