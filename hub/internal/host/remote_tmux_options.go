package host

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"strings"

	"golang.org/x/crypto/ssh"
)

const defaultTmuxBinary = "tmux"

var remoteTmuxOptions = []struct {
	scope      string
	name       string
	value      string
	bestEffort bool
}{
	{"-g", "mouse", "on", false},
	{"-s", "set-clipboard", "on", true},
}

func execSSHCommand(
	ctx context.Context, client *ssh.Client, args ...string,
) (stdout, stderr string, exitCode int, err error) {
	sshSession, err := client.NewSession()
	if err != nil {
		return "", "", 0, err
	}
	defer func() { _ = sshSession.Close() }() //nolint:errcheck // best-effort session cleanup

	var outBuf, errBuf bytes.Buffer
	sshSession.Stdout = &outBuf
	sshSession.Stderr = &errBuf

	if err := sshSession.Start(EncodePOSIXCommand(args...)); err != nil {
		return outBuf.String(), errBuf.String(), 0, err
	}

	var waitErr error
	waitDone := make(chan struct{})
	go func() {
		waitErr = sshSession.Wait()
		close(waitDone)
	}()

	select {
	case <-ctx.Done():
		_ = sshSession.Close() //nolint:errcheck // abort remote command on cancellation
		<-waitDone
		return outBuf.String(), errBuf.String(), 0, ctx.Err()
	case <-waitDone:
		if waitErr != nil {
			var exitErr *ssh.ExitError
			if errors.As(waitErr, &exitErr) {
				return outBuf.String(), errBuf.String(), exitErr.ExitStatus(), nil
			}
			return outBuf.String(), errBuf.String(), 0, waitErr
		}
		return outBuf.String(), errBuf.String(), 0, nil
	}
}

// ensureRemoteTmuxOptions configures mouse and clipboard propagation on a remote
// tmux server, inspecting each option first to avoid spurious client repaints.
// Options marked bestEffort (such as set-clipboard on older tmux servers) do not
// fail attachment when unsupported.
func ensureRemoteTmuxOptions(ctx context.Context, client *ssh.Client, tmuxPath string) error {
	if tmuxPath == "" {
		tmuxPath = defaultTmuxBinary
	}
	for _, opt := range remoteTmuxOptions {
		out, stderr, code, err := execSSHCommand(ctx, client, tmuxPath, "-u", "show-options", opt.scope+"v", opt.name)
		if err != nil {
			if ctx.Err() != nil {
				return ctx.Err()
			}
			if opt.bestEffort {
				continue
			}
			return fmt.Errorf("show-option %s: %w", opt.name, err)
		}
		if code != 0 {
			if opt.bestEffort {
				continue
			}
			return fmt.Errorf("show-option %s: %s", opt.name, strings.TrimSpace(stderr))
		}
		if strings.TrimSpace(out) == opt.value {
			continue
		}
		_, stderr, code, err = execSSHCommand(ctx, client, tmuxPath, "-u", "set-option", opt.scope, opt.name, opt.value)
		if err != nil {
			if ctx.Err() != nil {
				return ctx.Err()
			}
			if opt.bestEffort {
				continue
			}
			return fmt.Errorf("set-option %s: %w", opt.name, err)
		}
		if code != 0 {
			if opt.bestEffort {
				continue
			}
			return fmt.Errorf("set-option %s: %s", opt.name, strings.TrimSpace(stderr))
		}
	}
	return nil
}
