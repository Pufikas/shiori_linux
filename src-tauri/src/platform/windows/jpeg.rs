use std::mem::ManuallyDrop;

use windows::core::{w, Interface, Result, PWSTR};
use windows::Win32::Foundation::{E_FAIL, HGLOBAL};
use windows::Win32::Graphics::Imaging::{
    CLSID_WICImagingFactory, GUID_ContainerFormatJpeg, GUID_WICPixelFormat24bppBGR, GUID_WICPixelFormat32bppBGR,
    IWICBitmapFrameEncode, IWICBitmapSource, IWICImagingFactory, WICBitmapEncoderNoCache,
    WICBitmapInterpolationModeFant, WICJpegYCrCbSubsampling444,
};
use windows::Win32::System::Com::StructuredStorage::{
    CreateStreamOnHGlobal, GetHGlobalFromStream, IPropertyBag2, PROPBAG2,
};
use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED, STREAM_SEEK_CUR};
use windows::Win32::System::Memory::{GlobalLock, GlobalSize, GlobalUnlock};
use windows::Win32::System::Variant::{VARENUM, VARIANT, VARIANT_0, VARIANT_0_0, VARIANT_0_0_0, VT_R4, VT_UI1};

thread_local! {
    static FACTORY: Option<IWICImagingFactory> = unsafe {
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        CoCreateInstance(&CLSID_WICImagingFactory, None, CLSCTX_INPROC_SERVER).ok()
    };
}

pub fn encode(width: u32, height: u32, bgra: &[u8], quality: u8, max_width: u32) -> Option<Vec<u8>> {
    FACTORY.with(|factory| unsafe { write(factory.as_ref()?, width, height, bgra, quality, max_width).ok() })
}

fn variant(vt: VARENUM, value: VARIANT_0_0_0) -> VARIANT {
    VARIANT {
        Anonymous: VARIANT_0 {
            Anonymous: ManuallyDrop::new(VARIANT_0_0 {
                vt,
                wReserved1: 0,
                wReserved2: 0,
                wReserved3: 0,
                Anonymous: value,
            }),
        },
    }
}

fn option(name: PWSTR) -> PROPBAG2 {
    PROPBAG2 {
        pstrName: name,
        ..Default::default()
    }
}

unsafe fn write(
    factory: &IWICImagingFactory,
    width: u32,
    height: u32,
    bgra: &[u8],
    quality: u8,
    max_width: u32,
) -> Result<Vec<u8>> {
    let bitmap = factory.CreateBitmapFromMemory(width, height, &GUID_WICPixelFormat32bppBGR, width * 4, bgra)?;
    let (out_w, out_h) = if max_width > 0 && width > max_width {
        (max_width, (u64::from(height) * u64::from(max_width) / u64::from(width)).max(1) as u32)
    } else {
        (width, height)
    };
    let source: IWICBitmapSource = if (out_w, out_h) == (width, height) {
        bitmap.cast()?
    } else {
        let scaler = factory.CreateBitmapScaler()?;
        scaler.Initialize(&bitmap, out_w, out_h, WICBitmapInterpolationModeFant)?;
        scaler.cast()?
    };
    let stream = CreateStreamOnHGlobal(HGLOBAL::default(), true)?;
    let encoder = factory.CreateEncoder(&GUID_ContainerFormatJpeg, std::ptr::null())?;
    encoder.Initialize(&stream, WICBitmapEncoderNoCache)?;
    let mut frame: Option<IWICBitmapFrameEncode> = None;
    let mut bag: Option<IPropertyBag2> = None;
    encoder.CreateNewFrame(&mut frame, &mut bag)?;
    let frame = frame.ok_or(E_FAIL)?;
    if let Some(bag) = &bag {
        let names = [
            option(PWSTR(w!("ImageQuality").as_ptr() as *mut u16)),
            option(PWSTR(w!("JpegYCrCbSubsampling").as_ptr() as *mut u16)),
        ];
        let values = [
            variant(VT_R4, VARIANT_0_0_0 { fltVal: f32::from(quality.min(100)) / 100.0 }),
            variant(VT_UI1, VARIANT_0_0_0 { bVal: WICJpegYCrCbSubsampling444.0 as u8 }),
        ];
        bag.Write(names.len() as u32, names.as_ptr(), values.as_ptr())?;
    }
    frame.Initialize(bag.as_ref())?;
    frame.SetSize(out_w, out_h)?;
    let mut format = GUID_WICPixelFormat24bppBGR;
    frame.SetPixelFormat(&mut format)?;
    frame.WriteSource(&source, std::ptr::null())?;
    frame.Commit()?;
    encoder.Commit()?;
    let mut length = 0u64;
    stream.Seek(0, STREAM_SEEK_CUR, Some(&mut length))?;
    let memory = GetHGlobalFromStream(&stream)?;
    let start = GlobalLock(memory) as *const u8;
    if start.is_null() {
        return Err(E_FAIL.into());
    }
    let size = (length as usize).min(GlobalSize(memory));
    let jpeg = std::slice::from_raw_parts(start, size).to_vec();
    let _ = GlobalUnlock(memory);
    Ok(jpeg)
}
