use windows::Win32::Networking::NetworkListManager::{
    INetworkListManager, NetworkListManager, NLM_CONNECTIVITY_IPV4_INTERNET, NLM_CONNECTIVITY_IPV6_INTERNET,
    NLM_ENUM_NETWORK_CONNECTED, NLM_NETWORK_CATEGORY_PUBLIC,
};
use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CLSCTX_ALL, COINIT_MULTITHREADED};

pub fn is_public() -> bool {
    std::thread::spawn(|| unsafe { read_public() }).join().unwrap_or(false)
}

pub fn open_settings() -> Result<(), String> {
    super::shell::open("ms-settings:network-status")
}

unsafe fn read_public() -> bool {
    let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
    let Ok(list) = CoCreateInstance::<_, INetworkListManager>(&NetworkListManager, None, CLSCTX_ALL) else {
        return false;
    };
    let Ok(networks) = list.GetNetworks(NLM_ENUM_NETWORK_CONNECTED) else {
        return false;
    };
    let online = NLM_CONNECTIVITY_IPV4_INTERNET.0 | NLM_CONNECTIVITY_IPV6_INTERNET.0;
    let mut public = false;
    loop {
        let mut slot = [None];
        let mut fetched = 0u32;
        if networks.Next(&mut slot, Some(&mut fetched)).is_err() || fetched == 0 {
            break;
        }
        let Some(network) = slot[0].take() else {
            break;
        };
        if network.GetConnectivity().map_or(0, |c| c.0) & online == 0 {
            continue;
        }
        if network.GetCategory().is_ok_and(|c| c == NLM_NETWORK_CATEGORY_PUBLIC) {
            public = true;
        } else {
            return false;
        }
    }
    public
}
