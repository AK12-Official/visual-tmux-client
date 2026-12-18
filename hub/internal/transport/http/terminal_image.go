package http

import (
	"context"
	"errors"
	"mime"
	"net/http"
	"sync"
	"time"

	"github.com/AK12-Official/visual-tmux-client/hub/internal/host"
)

const defaultMaxTerminalImageBytes int64 = 20 * 1024 * 1024 // 20 MiB

var imageContentTypeExts = map[string]string{
	"image/png":  ".png",
	"image/jpeg": ".jpg",
	"image/webp": ".webp",
	"image/gif":  ".gif",
}

func (s *handlerState) stageTerminalPasteImage(w http.ResponseWriter, r *http.Request) {
	var ok bool
	s, ok = s.resolve(w, r, r.PathValue("hostId"))
	if !ok {
		return
	}
	if s.runtime.Images == nil {
		writeError(w, http.StatusNotImplemented, "host_unsupported")
		return
	}
	if !s.checkExpectedConnRev(w, r, nil) {
		return
	}

	mediaType, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil {
		writeError(w, http.StatusUnsupportedMediaType, "unsupported_media_type")
		return
	}
	ext, allowed := imageContentTypeExts[mediaType]
	if !allowed {
		writeError(w, http.StatusUnsupportedMediaType, "unsupported_media_type")
		return
	}

	maxBytes := defaultMaxTerminalImageBytes
	if s.cfg.MaxFileSize > 0 && s.cfg.MaxFileSize < maxBytes {
		maxBytes = s.cfg.MaxFileSize
	}
	r.Body = http.MaxBytesReader(w, r.Body, maxBytes)

	rc := http.NewResponseController(w)
	opTimeout := defaultFileOperationTimeout
	if s.cfg.FileOperationTimeout > 0 {
		opTimeout = s.cfg.FileOperationTimeout
	}
	opCtx, cancelOp := context.WithTimeout(r.Context(), opTimeout)
	stopWatcher := make(chan struct{})
	watcherDone := make(chan struct{})
	var stopOnce sync.Once
	stop := func() {
		stopOnce.Do(func() {
			close(stopWatcher)
			<-watcherDone
		})
	}
	defer cancelOp()
	defer stop()

	go func() {
		defer close(watcherDone)
		select {
		case <-stopWatcher:
			return
		case <-opCtx.Done():
			select {
			case <-stopWatcher:
				return
			default:
			}
			_ = rc.SetReadDeadline(time.Now()) //nolint:errcheck // abort stuck upload on cancellation
			_ = r.Body.Close()                 //nolint:errcheck // abort stuck upload on cancellation
		}
	}()

	stagedPath, err := s.runtime.Images.StageImage(opCtx, ext, r.Body, maxBytes)
	if err != nil {
		var oversized *http.MaxBytesError
		switch {
		case errors.As(err, &oversized), errors.Is(err, host.ErrImageTooLarge):
			writeError(w, http.StatusRequestEntityTooLarge, "image_too_large")
		case errors.Is(err, host.ErrImageEmpty):
			writeError(w, http.StatusBadRequest, "invalid_body")
		default:
			mapSessionError(w, err)
		}
		return
	}

	writeJSON(w, http.StatusCreated, map[string]string{"path": stagedPath})
}
