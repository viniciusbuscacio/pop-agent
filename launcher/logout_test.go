package main

import (
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"testing"
)

type logoutOfflineTransport struct{ t *testing.T }

func (transport logoutOfflineTransport) RoundTrip(*http.Request) (*http.Response, error) {
	transport.t.Fatal("logout requested the server")
	return nil, nil
}

func offlineLogoutLauncher(t *testing.T) *launcher {
	t.Helper()
	l := testLauncher(t)
	l.http = &http.Client{Transport: logoutOfflineTransport{t}}
	l.lookPath = func(string) (string, error) {
		t.Fatal("logout looked for Node")
		return "", nil
	}
	l.execute = func(string, string, []string) (int, error) {
		t.Fatal("logout started the CLI")
		return 1, nil
	}
	return l
}

func TestLogoutIsLocalAndRemovesOnlySelectedProfile(t *testing.T) {
	for _, tc := range []struct {
		args []string
		name string
		kept string
	}{
		{[]string{"logout"}, "default", "work"},
		{[]string{"logout", "--server", "work"}, "work", "default"},
		{[]string{"--server", "work", "logout"}, "work", "default"},
	} {
		t.Run(strings.Join(tc.args, " "), func(t *testing.T) {
			l := offlineLogoutLauncher(t)
			path := filepath.Join(l.configHome, "pop-agent", "profiles.json")
			if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
				t.Fatal(err)
			}
			const original = `{"default":{"url":"https://offline.example","token":"test-default"},"work":{"url":"https://work.example","token":"test-work","future":{"value":true}}}`
			if err := os.WriteFile(path, []byte(original), 0600); err != nil {
				t.Fatal(err)
			}
			if code := l.run(tc.args); code != 0 || l.stdout.(*strings.Builder).String() != `Signed out of "`+tc.name+`".`+"\n" {
				t.Fatalf("logout returned %d: stdout=%s stderr=%s", code, l.stdout, l.stderr)
			}
			data, err := os.ReadFile(path)
			if err != nil {
				t.Fatal(err)
			}
			var got, want map[string]any
			if err := json.Unmarshal(data, &got); err != nil {
				t.Fatal(err)
			}
			if err := json.Unmarshal([]byte(original), &want); err != nil {
				t.Fatal(err)
			}
			delete(want, tc.name)
			if !reflect.DeepEqual(got, want) || len(got) != 1 || got[tc.kept] == nil {
				t.Fatal("logout did not remove only the selected profile")
			}
			if runtime.GOOS != "windows" {
				info, err := os.Stat(path)
				if err != nil || info.Mode().Perm()&0077 != 0 {
					t.Fatalf("replacement profile file is not owner-only: %v, %v", info, err)
				}
			}
			l.stdout.(*strings.Builder).Reset()
			if code := l.run(tc.args); code != 0 || l.stdout.(*strings.Builder).String() != "Nothing to sign out of.\n" {
				t.Fatalf("second logout returned %d: stdout=%s stderr=%s", code, l.stdout, l.stderr)
			}
		})
	}
}

func TestLogoutWithNoProfilesDoesNotCreateStorage(t *testing.T) {
	l := offlineLogoutLauncher(t)
	if code := l.run([]string{"logout"}); code != 0 || l.stdout.(*strings.Builder).String() != "Nothing to sign out of.\n" {
		t.Fatalf("logout returned %d: stdout=%s stderr=%s", code, l.stdout, l.stderr)
	}
	if _, err := os.Stat(l.configHome); !os.IsNotExist(err) {
		t.Fatalf("logout should not create profile storage: %v", err)
	}
}

func TestLogoutDoesNotClaimSuccessOnProfileErrors(t *testing.T) {
	l := offlineLogoutLauncher(t)
	writeProfile(t, l, "https://offline.example")
	path := filepath.Join(l.configHome, "pop-agent", "profiles.json")
	const invalid = `{"default":{"token":"do-not-log"}`
	if err := os.WriteFile(path, []byte(invalid), 0600); err != nil {
		t.Fatal(err)
	}
	for _, args := range [][]string{{"logout"}, {"logout", "--server"}} {
		if code := l.run(args); code == 0 || l.stdout.(*strings.Builder).Len() != 0 || strings.Contains(l.stderr.(*strings.Builder).String(), "do-not-log") {
			t.Fatal("logout reported success or disclosed profile content")
		}
		data, err := os.ReadFile(path)
		if err != nil || string(data) != invalid {
			t.Fatalf("logout modified invalid storage: %v", err)
		}
	}
}
