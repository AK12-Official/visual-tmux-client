//go:build desktop && darwin

package main

/*
#cgo CFLAGS: -x objective-c -fobjc-arc
#cgo LDFLAGS: -framework Cocoa -framework WebKit
#include <stdlib.h>
int vtcInstallNavigation(void *window, const char *origin);
int vtcBlockedCount(void *window);
void vtcCancelOwnedDialogs(void *window);
void vtcPerformCopy(void *window);
void vtcPerformSelectAll(void *window);
*/
import "C"

import (
	"unsafe"

	"github.com/wailsapp/wails/v3/pkg/application"
)

func installNavigationGuard(window unsafe.Pointer, origin string) bool {
	cOrigin := C.CString(origin)
	defer C.free(unsafe.Pointer(cOrigin))
	return C.vtcInstallNavigation(window, cOrigin) != 0
}

func blockedNavigationCount(window unsafe.Pointer) int { return int(C.vtcBlockedCount(window)) }

func cancelOwnedDialogs(window *application.WebviewWindow) {
	application.InvokeSync(func() { C.vtcCancelOwnedDialogs(window.NativeWindow()) })
}

func attachEditMenu(menu *application.Menu, window *application.WebviewWindow) {
	editMenu := menu.AddSubmenu("Edit")
	editMenu.AddRole(application.Undo)
	editMenu.AddRole(application.Redo)
	editMenu.AddSeparator()
	editMenu.AddRole(application.Cut)
	editMenu.Add("Copy").SetAccelerator("CmdOrCtrl+C").OnClick(func(*application.Context) {
		application.InvokeSync(func() { C.vtcPerformCopy(window.NativeWindow()) })
	})
	editMenu.AddRole(application.Paste)
	editMenu.AddRole(application.PasteAndMatchStyle)
	editMenu.AddRole(application.Delete)
	editMenu.Add("Select All").SetAccelerator("CmdOrCtrl+A").OnClick(func(*application.Context) {
		application.InvokeSync(func() { C.vtcPerformSelectAll(window.NativeWindow()) })
	})
}
