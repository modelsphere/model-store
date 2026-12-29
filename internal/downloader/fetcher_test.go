package downloader

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/modelsphere/model-store/internal/config"
	"github.com/modelsphere/model-store/internal/resolver"
)

func TestResolveHuggingFaceCLI(t *testing.T) {
	makeLookPath := func(present ...string) func(string) (string, error) {
		set := make(map[string]struct{}, len(present))
		for _, p := range present {
			set[p] = struct{}{}
		}
		return func(name string) (string, error) {
			if _, ok := set[name]; ok {
				return "/usr/local/bin/" + name, nil
			}
			return "", errors.New("not found")
		}
	}

	tests := []struct {
		name       string
		configured string
		present    []string
		want       string
	}{
		{
			name:       "empty defaults to hf when present",
			configured: "",
			present:    []string{"hf"},
			want:       "hf",
		},
		{
			name:       "empty falls back to huggingface-cli when hf absent",
			configured: "",
			present:    []string{"huggingface-cli"},
			want:       "huggingface-cli",
		},
		{
			name:       "hf preferred when both present",
			configured: "hf",
			present:    []string{"hf", "huggingface-cli"},
			want:       "hf",
		},
		{
			name:       "hf falls back to huggingface-cli on older huggingface_hub",
			configured: "hf",
			present:    []string{"huggingface-cli"},
			want:       "huggingface-cli",
		},
		{
			name:       "legacy huggingface-cli falls back to hf on huggingface_hub >= 1.0",
			configured: "huggingface-cli",
			present:    []string{"hf"},
			want:       "hf",
		},
		{
			name:       "legacy huggingface-cli honored when present",
			configured: "huggingface-cli",
			present:    []string{"hf", "huggingface-cli"},
			want:       "huggingface-cli",
		},
		{
			name:       "neither standard binary present returns configured name",
			configured: "hf",
			present:    nil,
			want:       "hf",
		},
		{
			name:       "custom binary path is never silently overridden",
			configured: "/opt/custom/my-hf",
			present:    []string{"hf", "huggingface-cli"},
			want:       "/opt/custom/my-hf",
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			f := &MultiFetcher{
				cfg:      config.DownloaderConfig{HuggingFaceCLI: tc.configured},
				lookPath: makeLookPath(tc.present...),
			}
			if got := f.resolveHuggingFaceCLI(); got != tc.want {
				t.Fatalf("resolveHuggingFaceCLI() = %q, want %q", got, tc.want)
			}
		})
	}
}

func TestFetchHuggingFaceFallsBackToHF(t *testing.T) {
	binDir := t.TempDir()
	argsFile := filepath.Join(t.TempDir(), "args.txt")
	hfBin := filepath.Join(binDir, "hf")
	script := "#!/bin/sh\nprintf '%s\\n' \"$@\" > " + argsFile + "\nprintf 'HF_HOME=%s\\n' \"$HF_HOME\" >> " + argsFile + "\n"
	if err := os.WriteFile(hfBin, []byte(script), 0o755); err != nil {
		t.Fatalf("write fake hf binary: %v", err)
	}
	// Restrict PATH to binDir so only `hf` exists (no `huggingface-cli`).
	t.Setenv("PATH", binDir)

	modelDir := t.TempDir()
	stagingDir := filepath.Join(modelDir, ".staging", "qwen")
	if err := os.MkdirAll(stagingDir, 0o755); err != nil {
		t.Fatalf("mkdir staging: %v", err)
	}

	fetcher := NewMultiFetcher(config.DownloaderConfig{
		HuggingFaceCLI: "huggingface-cli",
	})
	err := fetcher.Fetch(context.Background(), FetchRequest{
		Source: resolver.ResolvedSource{
			URI:            "hf://Qwen/Qwen2.5-0.5B-Instruct",
			Revision:       "main",
			AllowPatterns:  []string{"*.safetensors"},
			IgnorePatterns: []string{"*.bin"},
		},
		StagingDir: stagingDir,
	})
	if err != nil {
		t.Fatalf("Fetch failed: %v", err)
	}

	raw, err := os.ReadFile(argsFile)
	if err != nil {
		t.Fatalf("read captured args: %v", err)
	}
	got := strings.TrimSpace(string(raw))
	wantLines := []string{
		"download",
		"Qwen/Qwen2.5-0.5B-Instruct",
		"--local-dir",
		stagingDir,
		"--revision",
		"main",
		"--include",
		"*.safetensors",
		"--exclude",
		"*.bin",
		"HF_HOME=" + filepath.Join(filepath.Dir(stagingDir), ".cache", "huggingface"),
	}
	if want := strings.Join(wantLines, "\n"); got != want {
		t.Fatalf("unexpected invocation:\ngot:\n%s\nwant:\n%s", got, want)
	}
}
