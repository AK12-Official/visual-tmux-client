//go:build desktop && linux

package main

import (
	"bytes"
	"context"
	"os"
	"os/exec"
	"strings"
	"time"
)

const (
	maxLinuxClipboardImageBytes = 20 * 1024 * 1024
	linuxClipboardImageMIME     = "image/png"
)

func readNativeClipboardImage() ([]byte, string, bool) {
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()

	if os.Getenv("WAYLAND_DISPLAY") != "" {
		if data, ok := readWaylandClipboardImage(ctx); ok {
			return data, linuxClipboardImageMIME, true
		}
	}

	if os.Getenv("DISPLAY") != "" {
		if data, ok := readX11ClipboardImage(ctx); ok {
			return data, linuxClipboardImageMIME, true
		}
	}

	return nil, "", false
}

func readWaylandClipboardImage(ctx context.Context) ([]byte, bool) {
	typesOut, err := exec.CommandContext(ctx, "wl-paste", "--list-types").Output()
	if err != nil || !strings.Contains(string(typesOut), linuxClipboardImageMIME) {
		return nil, false
	}
	data, err := runBoundedClipboardCmd(ctx, "wl-paste", "--type", linuxClipboardImageMIME)
	if err != nil || len(data) == 0 {
		return nil, false
	}
	return data, true
}

func readX11ClipboardImage(ctx context.Context) ([]byte, bool) {
	targetsOut, err := exec.CommandContext(
		ctx, "xclip", "-selection", "clipboard", "-t", "TARGETS", "-o",
	).Output()
	if err != nil || !strings.Contains(string(targetsOut), linuxClipboardImageMIME) {
		return nil, false
	}
	data, err := runBoundedClipboardCmd(
		ctx, "xclip", "-selection", "clipboard", "-t", linuxClipboardImageMIME, "-o",
	)
	if err != nil || len(data) == 0 {
		return nil, false
	}
	return data, true
}

func runBoundedClipboardCmd(ctx context.Context, name string, args ...string) ([]byte, error) {
	var out bytes.Buffer
	cmd := exec.CommandContext(ctx, name, args...)
	cmd.Stdout = &out
	if err := cmd.Run(); err != nil {
		return nil, err
	}
	if out.Len() > maxLinuxClipboardImageBytes {
		return nil, os.ErrInvalid
	}
	return out.Bytes(), nil
}
