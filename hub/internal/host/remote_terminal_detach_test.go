package host

import (
	"crypto/ed25519"
	"crypto/rand"
	"io"
	"net"
	"testing"
	"time"

	"golang.org/x/crypto/ssh"
)

type stalledWriteCloser struct {
	unblock chan struct{}
}

func (s *stalledWriteCloser) Write(p []byte) (int, error) {
	<-s.unblock
	return 0, io.ErrClosedPipe
}

func (s *stalledWriteCloser) Close() error {
	select {
	case <-s.unblock:
	default:
		close(s.unblock)
	}
	return nil
}

// TestRemoteProcessDetachUnblocksStalledWrite verifies that Detach/Close does
// not deadlock when a concurrent Write is blocked on an unresponsive transport.
func TestRemoteProcessDetachUnblocksStalledWrite(t *testing.T) {
	stalled := &stalledWriteCloser{unblock: make(chan struct{})}
	proc := &RemoteProcess{
		stdin: stalled,
	}

	writeStarted := make(chan struct{})
	writeDone := make(chan error, 1)
	go func() {
		close(writeStarted)
		_, err := proc.Write([]byte("echo hi\n"))
		writeDone <- err
	}()

	<-writeStarted
	time.Sleep(15 * time.Millisecond)

	detachDone := make(chan error, 1)
	go func() {
		detachDone <- proc.Detach()
	}()

	select {
	case err := <-detachDone:
		if err != nil {
			t.Fatalf("Detach returned unexpected error: %v", err)
		}
	case <-time.After(500 * time.Millisecond):
		_ = stalled.Close() //nolint:errcheck // unblock stalled mock on timeout
		t.Fatal("Detach deadlocked waiting on stalled Write")
	}

	select {
	case err := <-writeDone:
		if err == nil {
			t.Fatal("expected blocked Write to fail after Detach")
		}
	case <-time.After(500 * time.Millisecond):
		t.Fatal("blocked Write did not unblock after Detach")
	}
}

// TestRemoteProcessRealSSHDetachUnblocksStalledWrite exercises a real x/crypto/ssh
// session + ManagedConn where Write blocks on an exhausted SSH channel window
// (peer stops reading), verifying Detach closes the transport without deadlock
// or data race on ssh.Channel.sentEOF.
func TestRemoteProcessRealSSHDetachUnblocksStalledWrite(t *testing.T) {
	_, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	signer, err := ssh.NewSignerFromKey(priv)
	if err != nil {
		t.Fatal(err)
	}

	serverCfg := &ssh.ServerConfig{NoClientAuth: true}
	serverCfg.AddHostKey(signer)

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close() //nolint:errcheck // test listener cleanup

	go func() {
		c2, acceptErr := ln.Accept()
		if acceptErr != nil {
			return
		}
		defer c2.Close() //nolint:errcheck // test server conn cleanup
		sConn, chans, reqs, hsErr := ssh.NewServerConn(c2, serverCfg)
		if hsErr != nil {
			return
		}
		defer sConn.Close() //nolint:errcheck // test server cleanup
		go ssh.DiscardRequests(reqs)
		for newChan := range chans {
			ch, chReqs, acceptChErr := newChan.Accept()
			if acceptChErr != nil {
				return
			}
			go func() {
				for req := range chReqs {
					if req.WantReply {
						_ = req.Reply(true, nil) //nolint:errcheck // test mock reply
					}
				}
			}()
			// Deliberately never read from ch so the SSH remote window fills
			// and client stdin.Write blocks inside x/crypto/ssh.
			_ = ch
		}
	}()

	clientCfg := &ssh.ClientConfig{
		User:            "test",
		HostKeyCallback: ssh.InsecureIgnoreHostKey(), // localhost test server
		Timeout:         2 * time.Second,
	}
	client, err := ssh.Dial("tcp", ln.Addr().String(), clientCfg)
	if err != nil {
		t.Fatalf("ssh.Dial: %v", err)
	}
	sess, err := client.NewSession()
	if err != nil {
		t.Fatalf("NewSession: %v", err)
	}
	stdin, err := sess.StdinPipe()
	if err != nil {
		t.Fatalf("StdinPipe: %v", err)
	}
	if err := sess.Start("tmux"); err != nil {
		t.Fatalf("Start: %v", err)
	}

	proc := &RemoteProcess{
		conn:    &ManagedConn{Client: client},
		session: sess,
		stdin:   stdin,
	}

	// Write enough bytes to exhaust the SSH channel window so Write blocks.
	payload := make([]byte, 256*1024)
	writeStarted := make(chan struct{})
	writeDone := make(chan error, 1)
	go func() {
		close(writeStarted)
		for range 20 {
			if _, wErr := proc.Write(payload); wErr != nil {
				writeDone <- wErr
				return
			}
		}
		writeDone <- nil
	}()

	<-writeStarted
	time.Sleep(50 * time.Millisecond)

	detachDone := make(chan error, 1)
	go func() {
		detachDone <- proc.Detach()
	}()

	select {
	case <-detachDone:
	case <-time.After(1 * time.Second):
		t.Fatal("Detach deadlocked on stalled real SSH Write")
	}

	select {
	case wErr := <-writeDone:
		if wErr == nil {
			t.Fatal("expected stalled SSH Write to fail after Detach")
		}
	case <-time.After(1 * time.Second):
		t.Fatal("stalled real SSH Write did not unblock after Detach")
	}
}
