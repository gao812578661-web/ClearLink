#[cfg(target_os = "windows")]
mod platform {
    use std::ffi::OsStr;
    use std::mem::size_of;
    use std::os::windows::ffi::OsStrExt;
    use std::os::windows::process::CommandExt;
    use std::path::PathBuf;
    use std::process::Command;
    use std::ptr::{addr_of, null, null_mut};
    use std::sync::atomic::{AtomicIsize, Ordering};
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
    use windows_sys::Win32::Security::{
        GetTokenInformation, TokenElevation, TokenUser, SID, TOKEN_ELEVATION, TOKEN_QUERY,
        TOKEN_USER,
    };
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
        SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };
    use windows_sys::Win32::System::Threading::{
        GetCurrentProcess, OpenProcess, OpenProcessToken, PROCESS_SET_QUOTA, PROCESS_TERMINATE,
    };
    use winreg::enums::*;
    use winreg::RegKey;

    #[link(name = "shell32")]
    extern "system" {
        fn ShellExecuteW(
            hwnd: *mut core::ffi::c_void,
            lp_operation: *const u16,
            lp_file: *const u16,
            lp_parameters: *const u16,
            lp_directory: *const u16,
            n_show_cmd: i32,
        ) -> isize;
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn CreateMutexW(
            lp_mutex_attributes: *mut core::ffi::c_void,
            b_initial_owner: i32,
            lp_name: *const u16,
        ) -> HANDLE;
        fn GetLastError() -> u32;
    }

    #[link(name = "user32")]
    extern "system" {
        fn FindWindowW(lp_class_name: *const u16, lp_window_name: *const u16) -> isize;
        fn ShowWindow(h_wnd: isize, n_cmd_show: i32) -> i32;
        fn SetForegroundWindow(h_wnd: isize) -> i32;
    }

    static INSTANCE_MUTEX: AtomicIsize = AtomicIsize::new(0);
    static CHILD_JOB: AtomicIsize = AtomicIsize::new(0);
    const ERROR_ACCESS_DENIED: u32 = 5;
    const ERROR_ALREADY_EXISTS: u32 = 183;
    const SW_RESTORE: i32 = 9;

    const RUN_KEY: &str = "Software\\Microsoft\\Windows\\CurrentVersion\\Run";
    const APP_NAME: &str = "Shadowrocket";
    const TASK_NAME: &str = "ShadowrocketAutoLaunch";
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    fn to_wide(s: &str) -> Vec<u16> {
        OsStr::new(s).encode_wide().chain(Some(0)).collect()
    }

    fn schtasks_bin() -> PathBuf {
        if let Ok(root) = std::env::var("SystemRoot") {
            let p = PathBuf::from(root).join("System32").join("schtasks.exe");
            if p.is_file() {
                return p;
            }
        }
        PathBuf::from("schtasks.exe")
    }

    fn xml_escape(s: &str) -> String {
        let mut out = String::with_capacity(s.len());
        for ch in s.chars() {
            match ch {
                '&' => out.push_str("&amp;"),
                '<' => out.push_str("&lt;"),
                '>' => out.push_str("&gt;"),
                '"' => out.push_str("&quot;"),
                '\'' => out.push_str("&apos;"),
                _ => out.push(ch),
            }
        }
        out
    }

    fn current_user_sid() -> Option<String> {
        unsafe {
            let mut token: HANDLE = null_mut();
            if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) == 0 {
                return None;
            }

            let mut needed: u32 = 0;
            GetTokenInformation(token, TokenUser, null_mut(), 0, &mut needed);
            if needed < size_of::<TOKEN_USER>() as u32 {
                CloseHandle(token);
                return None;
            }

            let mut aligned_buf = vec![0u64; (needed as usize + 7) / 8];
            let buf_bytes = aligned_buf.len() * size_of::<u64>();
            let buf_start = aligned_buf.as_ptr() as usize;
            let buf_end = buf_start + buf_bytes;
            let ok = GetTokenInformation(
                token,
                TokenUser,
                aligned_buf.as_mut_ptr() as *mut _,
                needed,
                &mut needed,
            );
            CloseHandle(token);
            if ok == 0 {
                return None;
            }

            let token_user = &*(aligned_buf.as_ptr() as *const TOKEN_USER);
            let sid = token_user.User.Sid as *const SID;
            if sid.is_null() || (sid as usize) < buf_start || (sid as usize) + size_of::<SID>() > buf_end {
                return None;
            }

            let rev = (*sid).Revision;
            let sub_count = (*sid).SubAuthorityCount as usize;
            let ia = (*sid).IdentifierAuthority.Value;
            let auth_val: u64 = ((ia[0] as u64) << 40)
                | ((ia[1] as u64) << 32)
                | ((ia[2] as u64) << 24)
                | ((ia[3] as u64) << 16)
                | ((ia[4] as u64) << 8)
                | (ia[5] as u64);

            let sub_ptr = addr_of!((*sid).SubAuthority) as *const u32;
            let needed_sub_end = (sub_ptr as usize).saturating_add(sub_count.saturating_mul(size_of::<u32>()));
            if needed_sub_end > buf_end {
                return None;
            }

            let mut s = format!("S-{rev}-{auth_val}");
            for i in 0..sub_count {
                let sub = std::ptr::read_unaligned(sub_ptr.add(i));
                s.push_str(&format!("-{sub}"));
            }
            Some(s)
        }
    }

    fn current_user_id() -> String {
        if let Some(sid) = current_user_sid() {
            return sid;
        }
        let user = std::env::var("USERNAME").unwrap_or_default();
        if let Ok(domain) = std::env::var("USERDOMAIN") {
            if !domain.is_empty() && !user.is_empty() {
                return format!("{domain}\\{user}");
            }
        }
        user
    }

    fn task_exists() -> bool {
        Command::new(schtasks_bin())
            .args(["/Query", "/TN", TASK_NAME])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false)
    }

    fn registry_auto_launch_exists() -> bool {
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        hkcu.open_subkey(RUN_KEY)
            .and_then(|k| k.get_value::<String, _>(APP_NAME))
            .is_ok()
    }

    fn delete_registry_auto_launch() -> Result<(), String> {
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        match hkcu.open_subkey_with_flags(RUN_KEY, KEY_SET_VALUE) {
            Ok(key) => match key.delete_value(APP_NAME) {
                Ok(()) => Ok(()),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
                Err(e) => Err(format!("删除开机启动注册表项失败: {e}")),
            },
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(format!("打开开机启动注册表失败: {e}")),
        }
    }

    fn set_registry_auto_launch(val: &str) -> Result<(), String> {
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        let (key, _) = hkcu
            .create_subkey(RUN_KEY)
            .map_err(|e| format!("打开开机启动注册表失败: {e}"))?;
        key.set_value(APP_NAME, &val)
            .map_err(|e| format!("写入开机启动项失败: {e}"))?;
        Ok(())
    }

    fn delete_scheduled_task() -> Result<(), String> {
        if !task_exists() {
            return Ok(());
        }
        let output = Command::new(schtasks_bin())
            .args(["/Delete", "/TN", TASK_NAME, "/F"])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .map_err(|e| format!("调用 schtasks 删除自启动任务失败: {e}"))?;

        if output.status.success() || !task_exists() {
            return Ok(());
        }

        if !is_elevated() {
            return Err("关闭管理员计划任务自启需要管理员权限，请先点击「以管理员身份重启」后再关闭".to_string());
        }

        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
        let detail = if !stderr.is_empty() { stderr } else { stdout };
        Err(format!("删除开机计划任务失败: {detail}"))
    }

    fn create_elevated_scheduled_task(
        exe_path: &str,
        exe_dir: &str,
        args: &str,
    ) -> Result<(), String> {
        let uid_xml = xml_escape(&current_user_id());
        let exe_xml = xml_escape(exe_path);
        let args_xml = xml_escape(args);
        let dir_block = if exe_dir.trim().is_empty() {
            String::new()
        } else {
            format!(
                "\n      <WorkingDirectory>{}</WorkingDirectory>",
                xml_escape(exe_dir)
            )
        };

        let xml = format!(
            "<?xml version=\"1.0\" encoding=\"UTF-16\"?>\r\n\
<Task version=\"1.2\" xmlns=\"http://schemas.microsoft.com/windows/2004/02/mit/task\">\r\n\
  <Triggers>\r\n\
    <LogonTrigger>\r\n\
      <Enabled>true</Enabled>\r\n\
      <UserId>{uid_xml}</UserId>\r\n\
    </LogonTrigger>\r\n\
  </Triggers>\r\n\
  <Principals>\r\n\
    <Principal id=\"Author\">\r\n\
      <UserId>{uid_xml}</UserId>\r\n\
      <LogonType>InteractiveToken</LogonType>\r\n\
      <RunLevel>HighestAvailable</RunLevel>\r\n\
    </Principal>\r\n\
  </Principals>\r\n\
  <Settings>\r\n\
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>\r\n\
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>\r\n\
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>\r\n\
    <AllowHardTerminate>false</AllowHardTerminate>\r\n\
    <StartWhenAvailable>true</StartWhenAvailable>\r\n\
    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>\r\n\
    <IdleSettings>\r\n\
      <StopOnIdleEnd>false</StopOnIdleEnd>\r\n\
      <RestartOnIdle>false</RestartOnIdle>\r\n\
    </IdleSettings>\r\n\
    <AllowStartOnDemand>true</AllowStartOnDemand>\r\n\
    <Enabled>true</Enabled>\r\n\
    <Hidden>false</Hidden>\r\n\
    <RunOnlyIfIdle>false</RunOnlyIfIdle>\r\n\
    <WakeToRun>false</WakeToRun>\r\n\
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>\r\n\
    <Priority>7</Priority>\r\n\
  </Settings>\r\n\
  <Actions Context=\"Author\">\r\n\
    <Exec>\r\n\
      <Command>{exe_xml}</Command>\r\n\
      <Arguments>{args_xml}</Arguments>{dir_block}\r\n\
    </Exec>\r\n\
  </Actions>\r\n\
</Task>\r\n"
        );

        let mut utf16_bytes = Vec::with_capacity(2 + xml.len() * 2);
        utf16_bytes.extend_from_slice(&[0xFF, 0xFE]);
        for unit in xml.encode_utf16() {
            utf16_bytes.extend_from_slice(&unit.to_le_bytes());
        }

        let data_dir = crate::core::config::app_data_dir();
        let _ = std::fs::create_dir_all(&data_dir);
        let xml_path = data_dir.join(format!(
            ".autolaunch_{}_{}.xml",
            std::process::id(),
            uuid::Uuid::new_v4().simple()
        ));
        {
            use std::io::Write;
            let mut file = std::fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&xml_path)
                .map_err(|e| format!("创建计划任务临时配置失败: {e}"))?;
            file.write_all(&utf16_bytes)
                .map_err(|e| format!("写入计划任务配置失败: {e}"))?;
        }

        let output_res = Command::new(schtasks_bin())
            .args([
                "/Create",
                "/TN",
                TASK_NAME,
                "/XML",
                &xml_path.to_string_lossy(),
                "/F",
            ])
            .creation_flags(CREATE_NO_WINDOW)
            .output();

        let _ = std::fs::remove_file(&xml_path);

        let output = output_res.map_err(|e| format!("调用 schtasks 注册计划任务失败: {e}"))?;
        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
            let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
            let detail = if !stderr.is_empty() { stderr } else { stdout };
            return Err(format!("注册管理员开机计划任务失败: {detail}"));
        }
        Ok(())
    }

    pub fn detect_auto_launch_mode() -> String {
        if task_exists() {
            "task".to_string()
        } else if registry_auto_launch_exists() {
            "registry".to_string()
        } else {
            "off".to_string()
        }
    }

    pub fn is_elevated() -> bool {
        unsafe {
            let mut token: HANDLE = null_mut();
            if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) == 0 {
                return false;
            }
            let mut elevation = TOKEN_ELEVATION { TokenIsElevated: 0 };
            let mut ret_len: u32 = 0;
            let ok = GetTokenInformation(
                token,
                TokenElevation,
                &mut elevation as *mut _ as *mut _,
                size_of::<TOKEN_ELEVATION>() as u32,
                &mut ret_len,
            );
            CloseHandle(token);
            ok != 0 && elevation.TokenIsElevated != 0
        }
    }

    pub fn relaunch_as_admin() -> Result<(), String> {
        let exe = std::env::current_exe().map_err(|e| format!("获取程序路径失败: {e}"))?;
        let verb = to_wide("runas");
        let file = to_wide(&exe.to_string_lossy());
        let dir = exe
            .parent()
            .map(|p| to_wide(&p.to_string_lossy()));

        let res = unsafe {
            ShellExecuteW(
                null_mut(),
                verb.as_ptr(),
                file.as_ptr(),
                null(),
                dir.as_ref().map(|d| d.as_ptr()).unwrap_or(null()),
                1,
            )
        };

        if res <= 32 {
            return Err("用户取消了管理员权限提权或拉起失败".to_string());
        }
        Ok(())
    }

    pub fn set_auto_launch(enable: bool, silent: bool, elevated_tun: bool) -> Result<String, String> {
        if !enable {
            let _ = delete_registry_auto_launch();
            delete_scheduled_task()?;
            return Ok("off".to_string());
        }

        let exe = std::env::current_exe().map_err(|e| format!("获取程序路径失败: {e}"))?;
        if elevated_tun {
            if !is_elevated() {
                return Err("开启 TUN 开机自启需要管理员权限以创建高权限计划任务，请先点击「以管理员身份重启」，重启后再开启并保存（或先关闭 TUN 使用普通自启）".to_string());
            }
            let exe_str = exe.to_string_lossy().to_string();
            let dir_str = exe
                .parent()
                .map(|p| p.to_string_lossy().to_string())
                .unwrap_or_default();
            let args = if silent {
                "--autostart --silent"
            } else {
                "--autostart"
            };
            create_elevated_scheduled_task(&exe_str, &dir_str, args)?;
            let _ = delete_registry_auto_launch();
            return Ok("task".to_string());
        }

        if task_exists() {
            delete_scheduled_task()?;
        }
        let val = if silent {
            format!("\"{}\" --autostart --silent", exe.to_string_lossy())
        } else {
            format!("\"{}\" --autostart", exe.to_string_lossy())
        };
        set_registry_auto_launch(&val)?;
        Ok("registry".to_string())
    }

    fn single_instance_mutex_name() -> String {
        let exe_tag = std::env::current_exe()
            .ok()
            .and_then(|p| p.file_name().map(|n| n.to_string_lossy().to_ascii_lowercase()))
            .unwrap_or_else(|| "shadowrocket.exe".to_string());
        let cleaned: String = exe_tag
            .chars()
            .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' })
            .collect();
        format!("Local\\ClearLinkSingleInstance_{cleaned}")
    }

    pub fn release_single_instance() {
        let prev = INSTANCE_MUTEX.swap(0, Ordering::SeqCst);
        if prev != 0 {
            unsafe {
                CloseHandle(prev as HANDLE);
            }
        }
    }

    pub fn acquire_single_instance() -> bool {
        if INSTANCE_MUTEX.load(Ordering::SeqCst) != 0 {
            return true;
        }
        let wide_name = to_wide(&single_instance_mutex_name());
        let win_title = to_wide("Shadowrocket");

        for attempt in 0..4 {
            unsafe {
                let handle = CreateMutexW(null_mut(), 0, wide_name.as_ptr());
                if handle.is_null() {
                    if GetLastError() == ERROR_ACCESS_DENIED {
                        let hwnd = FindWindowW(null(), win_title.as_ptr());
                        if hwnd != 0 {
                            ShowWindow(hwnd, SW_RESTORE);
                            SetForegroundWindow(hwnd);
                        }
                        return false;
                    }
                    return true;
                }
                if GetLastError() == ERROR_ALREADY_EXISTS {
                    CloseHandle(handle);
                    if attempt < 3 {
                        std::thread::sleep(std::time::Duration::from_millis(150));
                        continue;
                    }
                    let hwnd = FindWindowW(null(), win_title.as_ptr());
                    if hwnd != 0 {
                        ShowWindow(hwnd, SW_RESTORE);
                        SetForegroundWindow(hwnd);
                    }
                    return false;
                }
                let prev = INSTANCE_MUTEX.swap(handle as isize, Ordering::SeqCst);
                if prev != 0 {
                    CloseHandle(prev as HANDLE);
                }
                return true;
            }
        }
        true
    }

    pub fn is_system_dark_mode() -> bool {
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        if let Ok(key) =
            hkcu.open_subkey("Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize")
        {
            if let Ok(val) = key.get_value::<u32, _>("AppsUseLightTheme") {
                return val == 0;
            }
        }
        false
    }

    fn ensure_child_job() -> Option<HANDLE> {
        let cached = CHILD_JOB.load(Ordering::Acquire);
        if cached != 0 {
            return Some(cached as HANDLE);
        }
        unsafe {
            let job = CreateJobObjectW(null(), null());
            if job.is_null() {
                return None;
            }
            let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            let ok = SetInformationJobObject(
                job,
                JobObjectExtendedLimitInformation,
                &info as *const _ as *const core::ffi::c_void,
                size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            );
            if ok == 0 {
                CloseHandle(job);
                return None;
            }
            match CHILD_JOB.compare_exchange(
                0,
                job as isize,
                Ordering::AcqRel,
                Ordering::Acquire,
            ) {
                Ok(_) => Some(job),
                Err(existing) => {
                    CloseHandle(job);
                    Some(existing as HANDLE)
                }
            }
        }
    }

    pub fn attach_child_to_kill_on_close_job(pid: u32) {
        let Some(job) = ensure_child_job() else {
            return;
        };
        unsafe {
            let proc_handle = OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, 0, pid);
            if proc_handle.is_null() {
                return;
            }
            let _ = AssignProcessToJobObject(job, proc_handle);
            CloseHandle(proc_handle);
        }
    }
}

#[cfg(not(target_os = "windows"))]
mod platform {
    pub fn detect_auto_launch_mode() -> String {
        "off".to_string()
    }
    pub fn is_elevated() -> bool {
        true
    }
    pub fn relaunch_as_admin() -> Result<(), String> {
        Ok(())
    }
    pub fn set_auto_launch(_enable: bool, _silent: bool, _elevated_tun: bool) -> Result<String, String> {
        Ok("off".to_string())
    }
    pub fn acquire_single_instance() -> bool {
        true
    }
    pub fn release_single_instance() {}
    pub fn is_system_dark_mode() -> bool {
        false
    }
    pub fn attach_child_to_kill_on_close_job(_pid: u32) {}
}

pub use platform::{
    acquire_single_instance, attach_child_to_kill_on_close_job, detect_auto_launch_mode,
    is_elevated, is_system_dark_mode, relaunch_as_admin, release_single_instance,
    set_auto_launch,
};
