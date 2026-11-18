//go:build windows

package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"unsafe"

	"golang.org/x/sys/windows"
)

func TestCredentialUIInfoLayout(t *testing.T) {
	var info credentialUIInfo
	// CREDUI_INFOW contains a DWORD followed by HWND, two pointers and HBITMAP.
	want := uintptr(40)
	if unsafe.Sizeof(uintptr(0)) == 4 {
		want = 20
	}
	if unsafe.Sizeof(info) != want || unsafe.Offsetof(info.banner)+unsafe.Sizeof(info.banner) != want {
		t.Fatal("CREDUI_INFOW ABI layout mismatch")
	}
}

func TestSaveLoginUsesProtectedOwnerOnlyWindowsACL(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "profiles.json")
	if err := os.WriteFile(path, []byte(`{"default":{"url":"https://pop.example","token":"old"}}`), 0600); err != nil {
		t.Fatal(err)
	}
	if err := saveLogin(path, loginProfile{URL: "https://pop.example", Token: "old"}, "replacement"); err != nil {
		t.Fatal(err)
	}
	user, err := windows.GetCurrentProcessToken().GetTokenUser()
	if err != nil {
		t.Fatal(err)
	}
	for _, entry := range []struct{ path, flags string }{{path, ""}, {dir, "OICI"}} {
		sd, err := windows.GetNamedSecurityInfo(entry.path, windows.SE_FILE_OBJECT, windows.DACL_SECURITY_INFORMATION)
		if err != nil {
			t.Fatal(err)
		}
		control, _, err := sd.Control()
		if err != nil || control&windows.SE_DACL_PROTECTED == 0 {
			t.Fatal("DACL inheritance is not disabled")
		}
		acl, _, err := sd.DACL()
		want := "(A;" + entry.flags + ";FA;;;" + user.User.Sid.String() + ")"
		if err != nil || acl == nil || acl.AceCount != 1 || !strings.Contains(sd.String(), want) {
			t.Fatalf("unexpected DACL: %s", sd.String())
		}
	}
}
