package host_test

import (
	"bytes"
	"context"
	"errors"
	"net"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"

	"github.com/AK12-Official/visual-tmux-client/hub/internal/host"
)

func TestLocalImageStager(t *testing.T) {
	dir := t.TempDir()
	stager := host.NewLocalImageStagerInDir(dir)

	payload := []byte("\x89PNG\r\n\x1a\nfake-png-bytes")
	staged, err := stager.StageImage(context.Background(), ".png", bytes.NewReader(payload), 1024)
	if err != nil {
		t.Fatalf("StageImage failed: %v", err)
	}
	if !strings.HasPrefix(staged, dir) || !strings.HasSuffix(staged, ".png") {
		t.Fatalf("unexpected staged path: %q", staged)
	}
	got, err := os.ReadFile(staged)
	if err != nil {
		t.Fatalf("ReadFile failed: %v", err)
	}
	if !bytes.Equal(got, payload) {
		t.Fatalf("bytes mismatch: got %x want %x", got, payload)
	}
	info, err := os.Stat(staged)
	if err != nil {
		t.Fatalf("Stat failed: %v", err)
	}
	if info.Mode().Perm() != 0600 {
		t.Fatalf("expected 0600 perms, got %o", info.Mode().Perm())
	}

	// Oversized payload cleans up partial file and returns ErrImageTooLarge
	_, err = stager.StageImage(context.Background(), ".png", bytes.NewReader(bytes.Repeat([]byte("a"), 20)), 10)
	if !errors.Is(err, host.ErrImageTooLarge) {
		t.Fatalf("expected ErrImageTooLarge, got %v", err)
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatalf("ReadDir failed: %v", err)
	}
	if len(entries) != 1 {
		t.Fatalf("expected failed oversized write to clean up temp file, got %d files", len(entries))
	}

	// Empty payload cleans up partial file and returns ErrImageEmpty
	_, err = stager.StageImage(context.Background(), ".png", bytes.NewReader(nil), 10)
	if !errors.Is(err, host.ErrImageEmpty) {
		t.Fatalf("expected ErrImageEmpty, got %v", err)
	}
	entries, err = os.ReadDir(dir)
	if err != nil {
		t.Fatalf("ReadDir failed: %v", err)
	}
	if len(entries) != 1 {
		t.Fatalf("expected empty write to clean up temp file, got %d files", len(entries))
	}
}

func TestRemoteImageStagerOverSFTP(t *testing.T) {
	listener, pubKey := startRealSFTPServer(t)
	_, portStr, err := net.SplitHostPort(listener.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	port, err := strconv.ParseUint(portStr, 10, 16)
	if err != nil {
		t.Fatal(err)
	}

	reg, _ := setupTestRegistryWithHost(t, "sftp-img-host", uint16(port), pubKey)
	mgr := host.NewConnectionManager(host.DefaultConnectionConfig(), reg)
	defer mgr.Close() //nolint:errcheck // test cleanup

	lease, err := mgr.Lease(context.Background(), "sftp-img-host")
	if err != nil {
		t.Fatalf("Lease failed: %v", err)
	}

	remoteDir := t.TempDir()
	stager := host.NewRemoteImageStagerInDir(lease, remoteDir)
	payload := []byte("\x89PNG\r\n\x1a\nremote-screenshot")

	staged, err := stager.StageImage(context.Background(), ".png", bytes.NewReader(payload), 1024)
	if err != nil {
		t.Fatalf("Remote StageImage failed: %v", err)
	}
	if filepath.Dir(staged) != remoteDir || !strings.HasSuffix(staged, ".png") {
		t.Fatalf("unexpected remote staged path: %q", staged)
	}
	got, err := os.ReadFile(staged)
	if err != nil {
		t.Fatalf("ReadFile failed: %v", err)
	}
	if !bytes.Equal(got, payload) {
		t.Fatalf("bytes mismatch: got %x want %x", got, payload)
	}
	info, err := os.Stat(staged)
	if err != nil {
		t.Fatalf("Stat failed: %v", err)
	}
	if info.Mode().Perm() != 0600 {
		t.Fatalf("expected 0600 perms on remote file, got %o", info.Mode().Perm())
	}

	// Oversized payload is rejected and leaves no partial file behind
	_, err = stager.StageImage(context.Background(), ".png", bytes.NewReader(bytes.Repeat([]byte("x"), 32)), 16)
	if !errors.Is(err, host.ErrImageTooLarge) {
		t.Fatalf("expected ErrImageTooLarge, got %v", err)
	}
	entries, err := os.ReadDir(remoteDir)
	if err != nil {
		t.Fatalf("ReadDir failed: %v", err)
	}
	if len(entries) != 1 {
		t.Fatalf("expected oversized remote upload to leave 1 file, got %d", len(entries))
	}
}
