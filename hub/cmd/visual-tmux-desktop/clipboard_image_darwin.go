//go:build desktop && darwin

package main

/*
#cgo CFLAGS: -x objective-c -fobjc-arc
#cgo LDFLAGS: -framework Cocoa
#include <stdlib.h>
int vtcReadClipboardImagePNG(void **outBuf, int *outLen);
*/
import "C"

import (
	"unsafe"

	"github.com/wailsapp/wails/v3/pkg/application"
)

func readNativeClipboardImage() ([]byte, string, bool) {
	var data []byte
	var ok bool
	application.InvokeSync(func() {
		var ptr unsafe.Pointer
		var n C.int
		if C.vtcReadClipboardImagePNG(&ptr, &n) != 0 && ptr != nil && n > 0 {
			defer C.free(ptr)
			data = C.GoBytes(ptr, n)
			ok = true
		}
	})
	if !ok {
		return nil, "", false
	}
	return data, "image/png", true
}
