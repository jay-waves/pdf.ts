//go:build windows

package main

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
)

const detachedProcess = 0x00000008

func launchFromInstaller() error {
	if err := startFromDesktop(); err != nil {
		return fmt.Errorf("launch from the Windows desktop: %w. Open a PDF from File Explorer to start pdf.ts", err)
	}
	return nil
}

func startFromDesktop() error {
	shell := windows.GetShellWindow()
	if shell == 0 {
		return fmt.Errorf("desktop shell is unavailable")
	}
	var pid uint32
	if _, err := windows.GetWindowThreadProcessId(shell, &pid); err != nil {
		return err
	}
	parent, err := windows.OpenProcess(windows.PROCESS_CREATE_PROCESS|windows.PROCESS_QUERY_LIMITED_INFORMATION, false, pid)
	if err != nil {
		return err
	}
	defer windows.CloseHandle(parent)

	var token windows.Token
	if err := windows.OpenProcessToken(parent, windows.TOKEN_QUERY|windows.TOKEN_DUPLICATE, &token); err != nil {
		return err
	}
	defer token.Close()
	var elevated, size uint32
	if err := windows.GetTokenInformation(token, windows.TokenElevation, (*byte)(unsafe.Pointer(&elevated)), uint32(unsafe.Sizeof(elevated)), &size); err != nil {
		return err
	}
	if elevated != 0 {
		return fmt.Errorf("desktop shell is elevated")
	}
	env, err := token.Environ(false)
	if err != nil {
		return err
	}
	executable, err := os.Executable()
	if err != nil {
		return err
	}
	// Windows inherits the selected parent's token, including its drive mappings.
	_, process, err := syscall.StartProcess(executable, []string{executable, "open"}, &syscall.ProcAttr{
		Dir: filepath.Dir(executable),
		Env: env,
		// Windows StartProcess requires three standard handle slots.
		Files: []uintptr{0, 0, 0},
		Sys: &syscall.SysProcAttr{
			ParentProcess:    syscall.Handle(parent),
			NoInheritHandles: true,
		},
	})
	if err != nil {
		return err
	}
	return syscall.CloseHandle(syscall.Handle(process))
}

func StartBackgroundProcess(executable string, args ...string) error {
	command := exec.Command(executable, args...)
	command.SysProcAttr = &syscall.SysProcAttr{
		CreationFlags: detachedProcess,
		HideWindow:    true,
	}
	if err := command.Start(); err != nil {
		return err
	}
	return command.Process.Release()
}
