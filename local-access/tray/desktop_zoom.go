package main

import (
	"errors"
	"io"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

// Only the Windows Desktop uses this file, next to its WebView data and
// outside the versioned installation. It never contains web or CLI settings.
type desktopZoomFile string

func validDesktopZoom(factor float64) bool {
	// Chromium's page zoom range. A positive range check also rejects NaN.
	return factor >= 0.25 && factor <= 5
}

func (path desktopZoomFile) load() float64 {
	f, err := os.Open(string(path))
	if err != nil {
		return 1
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, 65))
	if err != nil || len(data) > 64 {
		return 1
	}
	factor, err := strconv.ParseFloat(strings.TrimSpace(string(data)), 64)
	if err != nil || !validDesktopZoom(factor) {
		return 1
	}
	return factor
}

func (path desktopZoomFile) save(factor float64) error {
	if !validDesktopZoom(factor) {
		return errors.New("invalid Desktop zoom factor")
	}
	f, err := os.CreateTemp(filepath.Dir(string(path)), ".desktop-zoom-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	_, err = f.WriteString(strconv.FormatFloat(factor, 'g', -1, 64) + "\n")
	closeErr := f.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	return os.Rename(f.Name(), string(path))
}
