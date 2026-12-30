package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

// Logout belongs to the launcher so even a broken or missing CLI can forget a login.
func (l *launcher) logout(args []string) int {
	name := "default"
	if len(args) != 0 {
		if len(args) != 2 || args[0] != "--server" || strings.TrimSpace(args[1]) == "" || strings.HasPrefix(args[1], "--") {
			fmt.Fprintln(l.stderr, "Usage: pop logout [--server <profile>]")
			return 1
		}
		name = args[1]
	}

	path := filepath.Join(l.configHome, "pop-agent", "profiles.json")
	data, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		fmt.Fprintln(l.stdout, "Nothing to sign out of.")
		return 0
	}
	if err != nil {
		fmt.Fprintln(l.stderr, "Could not read the local Pop Agent profiles file. No profile was removed.")
		return 1
	}

	// Keep non-selected profiles intact, including fields unknown to this launcher.
	var profiles map[string]json.RawMessage
	if err := json.Unmarshal(data, &profiles); err != nil || profiles == nil {
		fmt.Fprintln(l.stderr, "The local Pop Agent profiles file is invalid. No profile was removed.")
		return 1
	}
	if _, ok := profiles[name]; !ok {
		fmt.Fprintln(l.stdout, "Nothing to sign out of.")
		return 0
	}
	delete(profiles, name)
	if err := replaceProfiles(path, profiles); err != nil {
		fmt.Fprintln(l.stderr, "Could not update the local Pop Agent profiles file. No profile was removed.")
		return 1
	}
	fmt.Fprintf(l.stdout, "Signed out of %q.\n", name)
	return 0
}

func replaceProfiles(path string, profiles map[string]json.RawMessage) error {
	// Use a unique owner-only temporary file in the same directory for atomic replacement.
	temporary, err := os.CreateTemp(filepath.Dir(path), ".profiles-*.tmp")
	if err != nil {
		return err
	}
	defer os.Remove(temporary.Name())
	encoder := json.NewEncoder(temporary)
	encoder.SetIndent("", "  ")
	writeErr := encoder.Encode(profiles)
	closeErr := temporary.Close()
	if writeErr != nil {
		return writeErr
	}
	if closeErr != nil {
		return closeErr
	}
	return atomicReplace(temporary.Name(), path)
}
