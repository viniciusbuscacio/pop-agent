//go:build windows

package main

import (
	"runtime"
	"unsafe"

	"golang.org/x/sys/windows"
)

const nativeSignInAvailable = true

// CREDUI_INFO and flags follow Microsoft's CredUIPromptForCredentialsW contract:
// https://learn.microsoft.com/windows/win32/api/wincred/nf-wincred-creduipromptforcredentialsw
// Generic, non-persistent credentials are never stored in Windows Credential Manager.
type credentialUIInfo struct {
	size    uint32
	parent  uintptr
	message *uint16
	caption *uint16
	banner  uintptr
}

func promptPassword(server string) (string, bool) {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	target, err := windows.UTF16PtrFromString(server)
	if err != nil {
		return "", false
	}
	message, _ := windows.UTF16PtrFromString("Server: " + server + "\nEnter your Pop Agent password to reconnect this computer. File-access permission will not change.")
	caption, _ := windows.UTF16PtrFromString("Sign in to Pop Agent")
	info := credentialUIInfo{message: message, caption: caption}
	info.size = uint32(unsafe.Sizeof(info))
	var username [514]uint16
	copy(username[:], []uint16{'O', 'w', 'n', 'e', 'r'})
	var password [514]uint16
	defer clear(password[:])
	var save int32
	const (
		genericCredentials  = 0x40000
		alwaysShowUI        = 0x00080
		doNotPersist        = 0x00002
		excludeCertificates = 0x00008
		keepUsername        = 0x100000
		flags               = genericCredentials | alwaysShowUI | doNotPersist | excludeCertificates | keepUsername
	)
	result, _, _ := windows.NewLazySystemDLL("credui.dll").NewProc("CredUIPromptForCredentialsW").Call(
		uintptr(unsafe.Pointer(&info)), uintptr(unsafe.Pointer(target)), 0, 0,
		uintptr(unsafe.Pointer(&username[0])), uintptr(len(username)),
		uintptr(unsafe.Pointer(&password[0])), uintptr(len(password)), uintptr(unsafe.Pointer(&save)), flags)
	if result != 0 {
		if result != uintptr(windows.ERROR_CANCELLED) {
			showSignInError("Could not open the secure sign-in dialog. Please try again.")
		}
		return "", false
	}
	return windows.UTF16ToString(password[:]), true
}

func showSignInError(message string) { setupDialog("Could not sign in", message, "OK", false) }

// Match the setup wizard's owner-only protected DACL, including inherited ACL removal.
func protectLoginPath(path string, directory bool) error {
	user, err := windows.GetCurrentProcessToken().GetTokenUser()
	if err != nil {
		return err
	}
	inheritance := ""
	if directory {
		inheritance = "OICI"
	}
	descriptor, err := windows.SecurityDescriptorFromString("D:P(A;" + inheritance + ";FA;;;" + user.User.Sid.String() + ")")
	if err != nil {
		return err
	}
	acl, _, err := descriptor.DACL()
	if err != nil {
		return err
	}
	return windows.SetNamedSecurityInfo(path, windows.SE_FILE_OBJECT, windows.DACL_SECURITY_INFORMATION|windows.PROTECTED_DACL_SECURITY_INFORMATION, nil, nil, acl, nil)
}
