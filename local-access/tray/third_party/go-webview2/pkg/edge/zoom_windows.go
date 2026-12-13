package edge

import (
	"log"
	"math"
	"runtime"
	"unsafe"

	"golang.org/x/sys/windows"
)

// EnablePersistentZoom is called on the controller thread before navigation.
// The handler lives with Chromium (and the controller) for the window lifetime.
func (e *Chromium) EnablePersistentZoom(initial float64, save func(float64)) error {
	// Desktop ships for Windows x64. SyscallN on this ABI copies the bits
	// of the by-value double to XMM1; do not use this calling convention on ARM.
	if runtime.GOARCH != "amd64" {
		return windows.ERROR_NOT_SUPPORTED
	}
	h := &zoomFactorChangedHandler{vtbl: &zoomVtbl, save: save, factor: initial}
	var token _EventRegistrationToken
	hr, _, _ := e.controller.vtbl.AddZoomFactorChanged.Call(uintptr(unsafe.Pointer(e.controller)), uintptr(unsafe.Pointer(h)), uintptr(unsafe.Pointer(&token)))
	if int32(hr) < 0 {
		return windows.Errno(hr)
	}
	e.zoomHandler = h
	return e.controller.putZoom(initial)
}

func (c *ICoreWebView2Controller) putZoom(factor float64) error {
	hr, _, _ := c.vtbl.PutZoomFactor.Call(uintptr(unsafe.Pointer(c)), uintptr(math.Float64bits(factor)))
	if int32(hr) < 0 {
		return windows.Errno(hr)
	}
	return nil
}

type zoomFactorChangedHandler struct {
	vtbl   *zoomFactorChangedVtbl
	save   func(float64)
	factor float64
}

type zoomFactorChangedVtbl struct {
	_IUnknownVtbl
	Invoke ComProc
}

var (
	iidZoomChanged = NewGUID("{B52D71D6-C4DF-4543-A90C-64A3E60F38CB}")
	iidUnknown     = NewGUID("{00000000-0000-0000-C000-000000000046}")
	zoomVtbl       = zoomFactorChangedVtbl{
		_IUnknownVtbl{
			NewComProc(func(h *zoomFactorChangedHandler, iid *GUID, out **zoomFactorChangedHandler) uintptr {
				if *iid != *iidZoomChanged && *iid != *iidUnknown {
					*out = nil
					return uintptr(windows.E_NOINTERFACE)
				}
				*out = h
				return 0
			}),
			NewComProc(func(*zoomFactorChangedHandler) uintptr { return 1 }),
			NewComProc(func(*zoomFactorChangedHandler) uintptr { return 1 }),
		},
		NewComProc(zoomChanged),
	}
)

func zoomChanged(h *zoomFactorChangedHandler, sender *ICoreWebView2Controller, _ uintptr) uintptr {
	var factor float64
	hr, _, _ := sender.vtbl.GetZoomFactor.Call(uintptr(unsafe.Pointer(sender)), uintptr(unsafe.Pointer(&factor)))
	if int32(hr) < 0 || factor == h.factor {
		return hr
	}
	// User zoom is page-specific. Make it the controller default as well, so
	// navigation doesn't undo it. Host puts of in-range factors don't fire events.
	h.apply(sender, factor)
	return 0
}

func (h *zoomFactorChangedHandler) apply(c *ICoreWebView2Controller, factor float64) {
	if err := c.putZoom(factor); err != nil {
		log.Printf("Could not apply Desktop zoom: %v", err)
		return
	}
	if factor != h.factor {
		h.factor = factor
		h.save(factor)
	}
}

var getKeyState = windows.NewLazySystemDLL("user32.dll").NewProc("GetKeyState")

func keyDown(key uintptr) bool {
	state, _, _ := getKeyState.Call(key)
	return state&0x8000 != 0
}

func (h *zoomFactorChangedHandler) handleReset(c *ICoreWebView2Controller, args *ICoreWebView2AcceleratorKeyPressedEventArgs, down func(uintptr) bool) bool {
	// Native Ctrl+0 targets the *host default*, not necessarily 100% after
	// restoring zoom. Consume just that reset; WebView2 owns +/- and wheel.
	kind, err := args.GetKeyEventKind()
	if err != nil || kind != COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN {
		return false
	}
	key, err := args.GetVirtualKey()
	if err != nil || !isZoomResetKey(key, down) {
		return false
	}
	if err := args.PutHandled(true); err != nil {
		return false
	}
	h.apply(c, 1)
	return true
}

func isZoomResetKey(key uint, down func(uintptr) bool) bool {
	const (
		shift        = 0x10
		control      = 0x11
		alt          = 0x12
		leftWindows  = 0x5b
		rightWindows = 0x5c
		numpad0      = 0x60
	)
	return (key == '0' || key == numpad0) && down(control) && !down(shift) && !down(alt) && !down(leftWindows) && !down(rightWindows)
}
