use std::fs::File;
use std::os::windows::io::AsRawHandle;

use windows::core::PCWSTR;
use windows::Win32::Foundation::{HANDLE, HMODULE};
use windows::Win32::System::Diagnostics::Debug::{
    MiniDumpWithIndirectlyReferencedMemory, MiniDumpWithProcessThreadData, MiniDumpWithThreadInfo,
    MiniDumpWithUnloadedModules, MiniDumpWriteDump, RtlCaptureStackBackTrace,
    SetUnhandledExceptionFilter, EXCEPTION_POINTERS, MINIDUMP_EXCEPTION_INFORMATION,
};
use windows::Win32::System::LibraryLoader::{
    GetModuleFileNameW, GetModuleHandleExW, GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS,
    GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT,
};
use windows::Win32::System::Threading::{GetCurrentProcess, GetCurrentProcessId, GetCurrentThreadId};

pub fn install() {
    unsafe {
        SetUnhandledExceptionFilter(Some(on_exception));
    }
}

fn module_of(address: usize) -> String {
    let mut module = HMODULE::default();
    let found = unsafe {
        GetModuleHandleExW(
            GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS | GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT,
            PCWSTR(address as *const u16),
            &mut module,
        )
    };
    if found.is_err() {
        return format!("0x{address:x}");
    }
    let mut name = [0u16; 260];
    let len = unsafe { GetModuleFileNameW(Some(module), &mut name) } as usize;
    let path = String::from_utf16_lossy(&name[..len]);
    let file = path.rsplit('\\').next().unwrap_or(&path).to_string();
    format!("{file}+0x{:x}", address - module.0 as usize)
}

unsafe extern "system" fn on_exception(info: *const EXCEPTION_POINTERS) -> i32 {
    let record = unsafe { &*(*info).ExceptionRecord };
    let code = record.ExceptionCode.0 as u32;

    let mut frames = [std::ptr::null_mut(); 48];
    let count = unsafe { RtlCaptureStackBackTrace(0, &mut frames, None) } as usize;
    let stack: Vec<String> = frames[..count]
        .iter()
        .map(|frame| format!("    {}", module_of(*frame as usize)))
        .collect();

    let Some(dump) = crate::crash::report_native(code, &module_of(record.ExceptionAddress as usize), &stack) else {
        return 0;
    };

    if let Ok(file) = File::create(dump) {
        let exception = MINIDUMP_EXCEPTION_INFORMATION {
            ThreadId: unsafe { GetCurrentThreadId() },
            ExceptionPointers: info as *mut _,
            ClientPointers: false.into(),
        };
        unsafe {
            let _ = MiniDumpWriteDump(
                GetCurrentProcess(),
                GetCurrentProcessId(),
                HANDLE(file.as_raw_handle()),
                MiniDumpWithThreadInfo
                    | MiniDumpWithIndirectlyReferencedMemory
                    | MiniDumpWithUnloadedModules
                    | MiniDumpWithProcessThreadData,
                Some(&exception),
                None,
                None,
            );
        }
    }
    0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn modules_are_named() {
        let here = module_of(modules_are_named as *const () as usize);
        assert!(here.contains(".exe+0x"), "{here}");
    }
}
