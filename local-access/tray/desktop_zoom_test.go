package main

import (
	"math"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestDesktopZoomPersistsNativeFactorAndReset(t *testing.T) {
	path := filepath.Join(t.TempDir(), "desktop-zoom")
	for _, factor := range []float64{1.25, 0.25, 5, 0.8999999999999999, 1} {
		if err := desktopZoomFile(path).save(factor); err != nil {
			t.Fatal(err)
		}
		if got := desktopZoomFile(path).load(); got != factor {
			t.Fatalf("reopened zoom = %v, want %v", got, factor)
		}
	}
}

func TestDesktopZoomInvalidPreference(t *testing.T) {
	path := desktopZoomFile(filepath.Join(t.TempDir(), "desktop-zoom"))
	if got := path.load(); got != 1 {
		t.Fatalf("missing preference = %v", got)
	}
	for _, text := range []string{"", "two", "NaN", "-Inf", "0.1", "5.5", "1.25" + strings.Repeat(" ", 80)} {
		if err := os.WriteFile(string(path), []byte(text), 0600); err != nil {
			t.Fatal(err)
		}
		if got := path.load(); got != 1 {
			t.Errorf("invalid preference %q = %v", text, got)
		}
	}
	if err := path.save(1.5); err != nil {
		t.Fatal(err)
	}
	for _, factor := range []float64{math.NaN(), math.Inf(1), -1, 6} {
		if err := path.save(factor); err == nil || path.load() != 1.5 {
			t.Fatal("invalid native factor replaced previous preference")
		}
	}
}
