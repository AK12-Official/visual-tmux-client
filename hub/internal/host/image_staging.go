package host

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"path"
	"slices"

	"github.com/pkg/sftp"
)

var (
	// ErrImageTooLarge is returned when a pasted image exceeds the configured size bound.
	ErrImageTooLarge = errors.New("image_too_large")
	// ErrImageEmpty is returned when a pasted image request carries zero bytes.
	ErrImageEmpty = errors.New("image_empty")
	// ErrInvalidImageType is returned when an image extension is not in the allowlist.
	ErrInvalidImageType = errors.New("invalid_image_type")
)

const imageTokenBytes = 8

var allowedImageExtensions = []string{".png", ".jpg", ".webp", ".gif"}

// ImageStager stages temporary pasted image files on a target host.
type ImageStager interface {
	StageImage(ctx context.Context, ext string, body io.Reader, maxBytes int64) (string, error)
}

// LocalImageStager writes pasted images to a local temporary directory with 0600 permissions.
type LocalImageStager struct {
	dir string
}

// NewLocalImageStager creates a LocalImageStager targeting os.TempDir().
func NewLocalImageStager() *LocalImageStager {
	return &LocalImageStager{}
}

// NewLocalImageStagerInDir creates a LocalImageStager targeting dir (primarily for tests).
func NewLocalImageStagerInDir(dir string) *LocalImageStager {
	return &LocalImageStager{dir: dir}
}

func validateImageExt(ext string) error {
	if !slices.Contains(allowedImageExtensions, ext) {
		return ErrInvalidImageType
	}
	return nil
}

func copyBounded(dst io.Writer, src io.Reader, maxBytes int64) (int64, error) {
	if maxBytes <= 0 {
		return 0, ErrImageTooLarge
	}
	limited := io.LimitReader(src, maxBytes+1)
	n, err := io.Copy(dst, limited)
	if err != nil {
		return n, err
	}
	if n == 0 {
		return 0, ErrImageEmpty
	}
	if n > maxBytes {
		return n, ErrImageTooLarge
	}
	return n, nil
}

func (s *LocalImageStager) StageImage(ctx context.Context, ext string, body io.Reader, maxBytes int64) (string, error) {
	if err := ctx.Err(); err != nil {
		return "", err
	}
	if err := validateImageExt(ext); err != nil {
		return "", err
	}
	dir := s.dir
	if dir == "" {
		dir = os.TempDir()
	}
	f, err := os.CreateTemp(dir, "vtc-paste-*"+ext)
	if err != nil {
		return "", fmt.Errorf("create local temp image: %w", err)
	}
	targetPath := f.Name()
	cleanup := true
	defer func() {
		_ = f.Close() //nolint:errcheck // close temp file
		if cleanup {
			_ = os.Remove(targetPath) //nolint:errcheck // remove incomplete temp file
		}
	}()

	if _, err := copyBounded(f, body, maxBytes); err != nil {
		return "", err
	}
	if err := f.Chmod(stageFilePerm); err != nil {
		return "", fmt.Errorf("chmod local temp image: %w", err)
	}
	if err := f.Close(); err != nil {
		return "", fmt.Errorf("close local temp image: %w", err)
	}
	cleanup = false
	return targetPath, nil
}

// RemoteImageStager writes pasted images to a remote SSH host over SFTP with 0600 permissions.
type RemoteImageStager struct {
	lease     ClientLease
	remoteDir string
}

// NewRemoteImageStager creates a RemoteImageStager targeting /tmp on the remote host.
func NewRemoteImageStager(lease ClientLease) *RemoteImageStager {
	return &RemoteImageStager{lease: lease, remoteDir: "/tmp"}
}

// NewRemoteImageStagerInDir creates a RemoteImageStager targeting remoteDir (primarily for tests).
func NewRemoteImageStagerInDir(lease ClientLease, remoteDir string) *RemoteImageStager {
	return &RemoteImageStager{lease: lease, remoteDir: remoteDir}
}

func randomHex(nBytes int) (string, error) {
	buf := make([]byte, nBytes)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	return hex.EncodeToString(buf), nil
}

func (s *RemoteImageStager) StageImage(
	ctx context.Context, ext string, body io.Reader, maxBytes int64,
) (string, error) {
	if err := ctx.Err(); err != nil {
		return "", err
	}
	if err := validateImageExt(ext); err != nil {
		return "", err
	}
	if err := s.lease.CheckValid(); err != nil {
		return "", err
	}

	conn, err := s.lease.OpenDedicated(ctx, "sftp")
	if err != nil {
		return "", fmt.Errorf("open dedicated sftp connection: %w", err)
	}
	defer func() { _ = conn.Close() }() //nolint:errcheck // close dedicated sftp conn

	client, err := sftp.NewClient(conn.Client)
	if err != nil {
		return "", &Error{Target: s.lease.Target, Code: ErrUnavailable, Cause: fmt.Errorf("sftp handshake: %w", err)}
	}
	defer func() { _ = client.Close() }() //nolint:errcheck // close sftp client

	token, err := randomHex(imageTokenBytes)
	if err != nil {
		return "", fmt.Errorf("generate image filename: %w", err)
	}
	dir := s.remoteDir
	if dir == "" {
		dir = "/tmp"
	}
	targetPath := path.Join(dir, "vtc-paste-"+token+ext)

	f, err := client.OpenFile(targetPath, os.O_CREATE|os.O_EXCL|os.O_WRONLY)
	if err != nil {
		return "", fmt.Errorf("create remote temp image: %w", err)
	}
	cleanup := true
	defer func() {
		_ = f.Close() //nolint:errcheck // close remote file
		if cleanup {
			_ = client.Remove(targetPath) //nolint:errcheck // remove incomplete remote file
		}
	}()

	if err := client.Chmod(targetPath, stageFilePerm); err != nil {
		return "", fmt.Errorf("chmod remote temp image: %w", err)
	}
	if _, err := copyBounded(f, body, maxBytes); err != nil {
		return "", err
	}
	if err := f.Close(); err != nil {
		return "", fmt.Errorf("close remote temp image: %w", err)
	}
	cleanup = false
	return targetPath, nil
}
