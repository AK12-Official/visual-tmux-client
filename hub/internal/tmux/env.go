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
	return append(FilterEnv(CommandEnv(), "TERM"), "TERM=xterm-256color")
}

func firstEnvValue(env []string, target string) (string, bool) {
	for _, kv := range env {
		key, val, ok := strings.Cut(kv, "=")
		if ok && key == target {
			return val, true
		}
	}
	return "", false
}

func isUTF8Locale(val string) bool {
	lower := strings.ToLower(val)
	return strings.Contains(lower, "utf-8") || strings.Contains(lower, "utf8")
}

func ensureUTF8Locale(env []string) []string {
	// POSIX setlocale(LC_CTYPE, "") precedence: non-empty LC_ALL > LC_CTYPE > LANG.
	for _, name := range []string{"LC_ALL", "LC_CTYPE", "LANG"} {
		if val, ok := firstEnvValue(env, name); ok && val != "" {
			if isUTF8Locale(val) {
				return env
			}
			break
		}
	}
	return append(FilterEnv(env, "LC_ALL", "LC_CTYPE"), "LC_CTYPE=en_US.UTF-8")
}
