package edge

import (
	"math"
	"reflect"
	"testing"
)

// Exercise the COM boundary without needing a running browser or altering the
// test user's zoom. On Win64 SyscallN mirrors the double in both RDX and XMM1.
func TestControllerZoomRestoreChangeAndReset(t *testing.T) {
	var h *zoomFactorChangedHandler
	var current float64
	var saved []float64
	c := &ICoreWebView2Controller{vtbl: &_ICoreWebView2ControllerVtbl{
		AddZoomFactorChanged: NewComProc(func(_ uintptr, handler *zoomFactorChangedHandler, token *_EventRegistrationToken) uintptr {
			h = handler
			token.Value = 42
			return 0
		}),
		PutZoomFactor: NewComProc(func(_, bits uintptr) uintptr {
			current = math.Float64frombits(uint64(bits))
			return 0
		}),
		GetZoomFactor: NewComProc(func(_ uintptr, value *float64) uintptr {
			*value = current
			return 0
		}),
	}}
	e := &Chromium{controller: c}
	if err := e.EnablePersistentZoom(1.5, func(factor float64) { saved = append(saved, factor) }); err != nil {
		t.Fatal(err)
	}
	if h == nil || current != 1.5 || len(saved) != 0 {
		t.Fatal("did not silently restore the saved factor on the controller")
	}
	current = 1.75 // Native key or wheel zoom.
	zoomChanged(h, c, 0)
	zoomChanged(h, c, 0) // No duplicate writes.
	// Ctrl+0 is handled here, not again by the engine using its restored default.
	var consumed bool
	args := &ICoreWebView2AcceleratorKeyPressedEventArgs{vtbl: &_ICoreWebView2AcceleratorKeyPressedEventArgsVtbl{
		GetKeyEventKind: NewComProc(func(_ uintptr, kind *uint32) uintptr { *kind = COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN; return 0 }),
		GetVirtualKey:   NewComProc(func(_ uintptr, key *uint32) uintptr { *key = '0'; return 0 }),
		PutHandled:      NewComProc(func(_, value uintptr) uintptr { consumed = value == 1; return 0 }),
	}}
	if !h.handleReset(c, args, func(vk uintptr) bool { return vk == 0x11 }) || !consumed {
		t.Fatal("Ctrl+0 not consumed")
	}

	if current != 1 || !reflect.DeepEqual(saved, []float64{1.75, 1}) {
		t.Fatalf("current %v, saved %v", current, saved)
	}
}

func TestOnlyPlainControlZeroIsIntercepted(t *testing.T) {
	for _, tt := range []struct {
		key  uint
		down []uintptr
		want bool
	}{
		{'0', []uintptr{0x11}, true}, {0x60, []uintptr{0x11}, true},
		{'0', nil, false}, {'0', []uintptr{0x11, 0x12}, false},
		{'0', []uintptr{0x11, 0x10}, false}, {'0', []uintptr{0x11, 0x5b}, false},
		{0xbb, []uintptr{0x11}, false}, {0xbd, []uintptr{0x11}, false},
	} {
		down := func(key uintptr) bool {
			for _, k := range tt.down {
				if k == key {
					return true
				}
			}
			return false
		}
		if isZoomResetKey(tt.key, down) != tt.want {
			t.Errorf("unexpected accelerator handling for %#v", tt)
		}
	}
}
