package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

func TestLoginOriginPolicy(t *testing.T) {
	for _, value := range []string{"https://pop.example", "http://127.0.0.1:8787", "http://[::1]:8787"} {
		if !validLoginURL(value) {
			t.Fatalf("rejected %s", value)
		}
	}
	for _, value := range []string{"http://pop.example", "https://user:secret@pop.example", "https://pop.example?token=x", "https://pop.example#token", "file:///tmp/test", "https:///missing"} {
		if validLoginURL(value) {
			t.Fatalf("accepted %s", value)
		}
	}
}

func TestLoginUsesExistingPasswordEndpoint(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "POST" || r.URL.Path != "/v1/login" || r.Header.Get("Content-Type") != "application/json" {
			t.Error("unexpected login request")
		}
		var body map[string]string
		if json.NewDecoder(r.Body).Decode(&body) != nil || body["password"] != "test password" {
			t.Error("password missing")
		}
		if r.Header.Get("Authorization") != "" {
			t.Error("must not send stale session")
		}
		_, _ = w.Write([]byte(`{"token":"new-session"}`))
	}))
	defer server.Close()
	token, err := requestLogin(context.Background(), server.URL, "test password")
	if err != nil || token != "new-session" {
		t.Fatalf("login failed: %v", err)
	}
}

func TestLoginRefusesRedirects(t *testing.T) {
	called := false
	target := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { called = true }))
	defer target.Close()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { http.Redirect(w, r, target.URL, 307) }))
	defer server.Close()
	if _, err := requestLogin(context.Background(), server.URL, "private"); err == nil {
		t.Fatal("redirect accepted")
	}
	if called {
		t.Fatal("password forwarded")
	}
}

func TestLoginErrorsNeverExposeServerBody(t *testing.T) {
	for _, status := range []int{401, 429, 500, 200} {
		t.Run(http.StatusText(status), func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.WriteHeader(status)
				_, _ = w.Write([]byte("private-server-response"))
			}))
			defer server.Close()
			_, err := requestLogin(context.Background(), server.URL, "private-password")
			if err == nil || strings.Contains(err.Error(), "private") {
				t.Fatal("unsafe or missing error")
			}
		})
	}
}

func TestSaveLoginPreservesOtherProfilesAndPermissions(t *testing.T) {
	path := filepath.Join(t.TempDir(), "profiles.json")
	data := `{"default":{"url":"https://pop.example","token":"old"},"other":{"url":"https://other.example","token":"keep"}}`
	if err := os.WriteFile(path, []byte(data), 0600); err != nil {
		t.Fatal(err)
	}
	_, previous, err := readProfiles(path)
	if err != nil {
		t.Fatal(err)
	}
	if err := saveLogin(path, previous, "new"); err != nil {
		t.Fatal(err)
	}
	profiles, saved, err := readProfiles(path)
	if err != nil || saved.Token != "new" || !strings.Contains(string(profiles["other"]), "keep") {
		t.Fatal("profiles not preserved")
	}
	info, _ := os.Stat(path)
	if runtime.GOOS != "windows" && info.Mode().Perm() != 0600 {
		t.Fatal("token file is not owner-only")
	}
	if err := saveLogin(path, previous, "stale"); err == nil {
		t.Fatal("overwrote a newer login")
	}
}

func TestSaveLoginLeavesCorruptProfileUntouched(t *testing.T) {
	path := filepath.Join(t.TempDir(), "profiles.json")
	if err := os.WriteFile(path, []byte("corrupt"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := saveLogin(path, loginProfile{}, "new"); err == nil {
		t.Fatal("corrupt profile accepted")
	}
	data, _ := os.ReadFile(path)
	if string(data) != "corrupt" {
		t.Fatal("profile overwritten")
	}
}

func TestTrayInvalidatesAccessAndIgnoresOldChild(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	current := &exec.Cmd{}
	a := &app{command: current, accessKnown: true, accessEnabled: true}
	a.scan(strings.NewReader("{\"kind\":\"authentication-required\"}\n"), current)
	if a.accessKnown || a.status != "Sign-in required" {
		t.Fatal("stale live permission after authentication failure")
	}
	a.scan(strings.NewReader("{\"kind\":\"access-policy\",\"enabled\":true}\n"), &exec.Cmd{})
	if a.accessKnown {
		t.Fatal("old child restored stale permission")
	}
	a.scan(strings.NewReader("{\"kind\":\"access-policy\",\"enabled\":true}\n"), current)
	if !a.accessKnown || a.status != "Access enabled" {
		t.Fatal("live policy not applied")
	}
	a.scan(strings.NewReader("{\"kind\":\"closed\"}\n"), current)
	if a.accessKnown {
		t.Fatal("stale live permission after disconnect")
	}
}

func TestTrayRefusalSurvivesClosedOrdering(t *testing.T) {
	for _, refusal := range []struct{ kind, status string }{{"authentication-required", "Sign-in required"}, {"outdated", "Update required"}} {
		for _, events := range []string{
			`{"kind":"` + refusal.kind + `"}` + "\n" + `{"kind":"closed"}` + "\n",
			`{"kind":"closed"}` + "\n" + `{"kind":"` + refusal.kind + `"}` + "\n",
		} {
			cmd := &exec.Cmd{}
			a := &app{command: cmd, connected: true, accessKnown: true, accessEnabled: true}
			a.scan(strings.NewReader(events), cmd)
			if a.status != refusal.status || a.connected || a.accessKnown {
				t.Fatalf("lost refusal: %+v", a)
			}
		}
	}
}

func TestNativeSignInCancellationLeavesProfileUntouched(t *testing.T) {
	t.Setenv("XDG_CONFIG_HOME", t.TempDir())
	path, _ := profilePath()
	os.MkdirAll(filepath.Dir(path), 0700)
	original := []byte(`{"default":{"url":"https://pop.example","token":"old"}}`)
	os.WriteFile(path, original, 0600)
	a := &app{ctx: context.Background(), status: "Sign-in required"}
	a.signInWith(func(server string) (string, bool) {
		if server != "https://pop.example" {
			t.Fatal("wrong server shown")
		}
		return "", false
	}, func(message string) { t.Fatal(message) })
	saved, _ := os.ReadFile(path)
	if string(saved) != string(original) || a.signingIn || a.status != "Sign-in required" {
		t.Fatal("cancel changed login or status")
	}
}

func TestNativeSignInDoesNotOverwriteConcurrentLogin(t *testing.T) {
	t.Setenv("XDG_CONFIG_HOME", t.TempDir())
	path, _ := profilePath()
	os.MkdirAll(filepath.Dir(path), 0700)
	replacement := []byte(`{"default":{"url":"https://other.example","token":"concurrent"}}`)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		os.WriteFile(path, replacement, 0600)
		_, _ = w.Write([]byte(`{"token":"late-login"}`))
	}))
	defer server.Close()
	data, _ := json.Marshal(map[string]loginProfile{"default": {URL: server.URL, Token: "old"}})
	os.WriteFile(path, data, 0600)
	a := &app{ctx: context.Background()}
	var message string
	a.signInWith(func(string) (string, bool) { return "password", true }, func(value string) { message = value })
	saved, _ := os.ReadFile(path)
	if string(saved) != string(replacement) || !strings.Contains(message, "changed") {
		t.Fatal("concurrent profile was not preserved")
	}
	files, _ := filepath.Glob(filepath.Join(filepath.Dir(path), ".profiles-*"))
	if len(files) != 0 {
		t.Fatal("temporary credential file leaked")
	}
}

func TestNativeSignInQuitDoesNotSaveReturnedToken(t *testing.T) {
	t.Setenv("XDG_CONFIG_HOME", t.TempDir())
	path, _ := profilePath()
	os.MkdirAll(filepath.Dir(path), 0700)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	a := &app{ctx: ctx}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		a.mu.Lock()
		a.quitting = true
		a.mu.Unlock()
		_, _ = w.Write([]byte(`{"token":"must-not-save"}`))
	}))
	defer server.Close()
	original, _ := json.Marshal(map[string]loginProfile{"default": {URL: server.URL, Token: "old"}})
	os.WriteFile(path, original, 0600)
	a.signInWith(func(string) (string, bool) { return "password", true }, func(message string) { t.Fatal(message) })
	saved, _ := os.ReadFile(path)
	if string(saved) != string(original) || a.signingIn {
		t.Fatal("quit persisted a late login")
	}
}

func TestLoginCancellationIsSanitized(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if token, err := requestLogin(ctx, "https://pop.example", "private-password"); token != "" || err == nil || strings.Contains(err.Error(), "private") {
		t.Fatal("cancelled request leaked credentials or succeeded")
	}
}

func TestTrayChildExitPreservesAuthenticationRequired(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("Unix fake launcher")
	}
	home := t.TempDir()
	t.Setenv("HOME", home)
	dir := filepath.Join(home, ".local", "bin")
	os.MkdirAll(dir, 0700)
	os.WriteFile(filepath.Join(dir, "pop"), []byte("#!/bin/sh\nprintf '%s\\n' '{\"kind\":\"authentication-required\"}' '{\"kind\":\"closed\"}'\n"), 0700)
	log, err := os.CreateTemp(t.TempDir(), "diagnostics")
	if err != nil {
		t.Fatal(err)
	}
	defer log.Close()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	a := &app{ctx: ctx, log: log}
	a.start()
	deadline := time.Now().Add(2 * time.Second)
	for {
		a.mu.Lock()
		stopped, status := a.command == nil, a.status
		a.mu.Unlock()
		if stopped {
			if status != "Sign-in required" {
				t.Fatalf("exit replaced refusal: %s", status)
			}
			break
		}
		if time.Now().After(deadline) {
			a.stop()
			t.Fatal("child did not exit")
		}
		time.Sleep(time.Millisecond)
	}
}
