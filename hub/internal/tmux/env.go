package tmux

import (
	"os"
	"strings"
)

// ScrubbedEnv returns the process environment with hub secrets and tmux nesting variables removed.
func ScrubbedEnv() []string {
	return FilterEnv(os.Environ(), "TMUX", "TMUX_PANE", "VISUAL_TMUX_CLIENT_TOKEN")
}

// FilterEnv returns env with entries whose key matches any of the given drop names removed.
func FilterEnv(env []string, drop ...string) []string {
	dropSet := make(map[string]struct{}, len(drop))
	for _, d := range drop {
		dropSet[d] = struct{}{}
	}
	var out []string
	for _, kv := range env {
		key := kv
		if i := strings.IndexByte(kv, '='); i >= 0 {
			key = kv[:i]
		}
		if _, ok := dropSet[key]; ok {
			continue
		}
		out = append(out, kv)
	}
	return out
}

// CommandEnv returns the process environment with hub secrets and tmux nesting
// variables removed, plus a UTF-8 locale fallback when none is configured.
func CommandEnv() []string {
	return ensureUTF8Locale(ScrubbedEnv())
}

// ChildEnv returns an environment for attached session processes with hub secrets removed,
// TERM pinned to xterm-256color, and a UTF-8 locale fallback when none is configured.
func ChildEnv() []string {
	return append(CommandEnv(), "TERM=xterm-256color")
}

func ensureUTF8Locale(env []string) []string {
	for _, kv := range env {
		key, val, ok := strings.Cut(kv, "=")
		if !ok {
			continue
		}
		switch key {
		case "LC_ALL", "LC_CTYPE", "LANG":
			lower := strings.ToLower(val)
			if strings.Contains(lower, "utf-8") || strings.Contains(lower, "utf8") {
				return env
			}
		}
	}
	return append(env, "LC_CTYPE=en_US.UTF-8")
}
