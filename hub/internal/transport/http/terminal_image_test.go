package http

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	"github.com/AK12-Official/visual-tmux-client/hub/internal/host"
)

func TestStageTerminalPasteImageEndpoint(t *testing.T) {
	cfg := testRouterConfig("test-secret-token", nil)
	cfg.MaxFileSize = 64
	router := NewRouter(cfg, &mockSessionService{}, nil, &mockTicketIssuer{}, nil)
	const localPasteRoute = "/api/hosts/local/terminal-paste-image"

	t.Run("rejects_unauthenticated", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodPost, localPasteRoute, bytes.NewReader([]byte("png")))
		req.Header.Set("Content-Type", "image/png")
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)
		if rec.Code != http.StatusUnauthorized {
			t.Fatalf("expected 401, got %d", rec.Code)
		}
	})

	t.Run("rejects_unsupported_media_type", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodPost, localPasteRoute, bytes.NewReader([]byte("hello")))
		req.Header.Set("Authorization", "Bearer test-secret-token")
		req.Header.Set("Content-Type", "text/plain")
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)
		if rec.Code != http.StatusUnsupportedMediaType {
			t.Fatalf("expected 415, got %d: %s", rec.Code, rec.Body.String())
		}
	})

	t.Run("rejects_empty_body", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodPost, localPasteRoute, bytes.NewReader(nil))
		req.Header.Set("Authorization", "Bearer test-secret-token")
		req.Header.Set("Content-Type", "image/png")
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("expected 400, got %d: %s", rec.Code, rec.Body.String())
		}
	})

	t.Run("rejects_oversized_payload", func(t *testing.T) {
		oversized := bytes.NewReader(bytes.Repeat([]byte("a"), 65))
		req := httptest.NewRequest(http.MethodPost, localPasteRoute, oversized)
		req.Header.Set("Authorization", "Bearer test-secret-token")
		req.Header.Set("Content-Type", "image/png")
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)
		if rec.Code != http.StatusRequestEntityTooLarge {
			t.Fatalf("expected 413, got %d: %s", rec.Code, rec.Body.String())
		}
	})

	t.Run("stages_valid_png_on_local_host", func(t *testing.T) {
		payload := []byte("\x89PNG\r\n\x1a\nok")
		req := httptest.NewRequest(http.MethodPost, localPasteRoute, bytes.NewReader(payload))
		req.Header.Set("Authorization", "Bearer test-secret-token")
		req.Header.Set("Content-Type", "image/png")
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)
		if rec.Code != http.StatusCreated {
			t.Fatalf("expected 201, got %d: %s", rec.Code, rec.Body.String())
		}
		var body struct {
			Path string `json:"path"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
			t.Fatalf("decode response: %v", err)
		}
		if !strings.HasSuffix(body.Path, ".png") {
			t.Fatalf("expected .png path, got %q", body.Path)
		}
		t.Cleanup(func() { _ = os.Remove(body.Path) }) //nolint:errcheck // cleanup
		got, err := os.ReadFile(body.Path)
		if err != nil {
			t.Fatalf("ReadFile failed: %v", err)
		}
		if !bytes.Equal(got, payload) {
			t.Fatalf("staged content mismatch")
		}
	})

	t.Run("returns_404_for_unknown_host", func(t *testing.T) {
		req := httptest.NewRequest(
			http.MethodPost,
			"/api/hosts/missing/terminal-paste-image",
			bytes.NewReader([]byte("x")),
		)
		req.Header.Set("Authorization", "Bearer test-secret-token")
		req.Header.Set("Content-Type", "image/png")
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)
		if rec.Code != http.StatusNotFound {
			t.Fatalf("expected 404, got %d", rec.Code)
		}
	})

	t.Run("returns_501_when_host_has_no_image_stager", func(t *testing.T) {
		custom := NewRouterWithResolver(cfg, &mockResolver{
			resolveFn: func(_ context.Context, _ host.ID) (host.Runtime, error) {
				return host.Runtime{Target: host.Target{HostID: "local", Revision: 1, ConnectionRevision: 1}}, nil
			},
		}, &mockTicketIssuer{}, nil)
		req := httptest.NewRequest(http.MethodPost, localPasteRoute, bytes.NewReader([]byte("x")))
		req.Header.Set("Authorization", "Bearer test-secret-token")
		req.Header.Set("Content-Type", "image/png")
		rec := httptest.NewRecorder()
		custom.ServeHTTP(rec, req)
		if rec.Code != http.StatusNotImplemented {
			t.Fatalf("expected 501, got %d", rec.Code)
		}
	})
}
