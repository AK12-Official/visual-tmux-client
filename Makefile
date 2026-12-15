VERSION ?= 0.7.0
GOLANGCI_LINT_VERSION ?= 2.13.2
DESKTOP_BINARY ?= visual-tmux-desktop
DESKTOP_LDFLAGS = -s -w -X main.version=$(VERSION)
ifeq ($(shell uname -s),Darwin)
DESKTOP_ENV = MACOSX_DEPLOYMENT_TARGET=12.0 CGO_ENABLED=1
DESKTOP_LDFLAGS += -extldflags=-mmacosx-version-min=12.0
else
DESKTOP_ENV = CGO_ENABLED=1
endif

.PHONY: build build-desktop web test package package-desktop clean lint fmt install-lint

build: web
	cd hub && go build -trimpath -ldflags "-s -w -X main.version=$(VERSION)" -o visual-tmux-client ./cmd/visual-tmux-client

build-desktop: web
	cd hub && $(DESKTOP_ENV) go build -trimpath -tags desktop -ldflags "$(DESKTOP_LDFLAGS)" -o ../$(DESKTOP_BINARY) ./cmd/visual-tmux-desktop

web:
	npm --prefix hub/web ci
	npm --prefix hub/web run build

install-lint:
	./scripts/install-golangci-lint.sh

lint: web
	@which golangci-lint > /dev/null 2>&1 || { \
		echo "golangci-lint not found. Install version $(GOLANGCI_LINT_VERSION) via 'make install-lint' or ./scripts/install-golangci-lint.sh" >&2; \
		exit 1; \
	}
	cd hub && golangci-lint config verify --config ../.golangci.yml
	cd hub && golangci-lint run --config ../.golangci.yml ./...

fmt:
	@which golangci-lint > /dev/null 2>&1 || { \
		echo "golangci-lint not found. Install version $(GOLANGCI_LINT_VERSION) via 'make install-lint' or ./scripts/install-golangci-lint.sh" >&2; \
		exit 1; \
	}
	cd hub && golangci-lint fmt --config ../.golangci.yml

test: web
	node --test 'scripts/ci-*.test.mjs'
	npm --prefix hub/web test
	cd hub && go test ./...
	cd hub && go vet ./...

package:
	VERSION=$(VERSION) ./scripts/package.sh

package-desktop: build-desktop
	DESKTOP_VERSION=$(VERSION) DESKTOP_BINARY=./$(DESKTOP_BINARY) sh scripts/package-desktop.sh

clean:
	rm -rf hub/web/dist hub/visual-tmux-client $(DESKTOP_BINARY) release desktop-packages
