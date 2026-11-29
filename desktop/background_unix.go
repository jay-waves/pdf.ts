//go:build !windows

package main

import (
	"os/exec"
	"syscall"
)

func launchFromInstaller() error {
	return usageError()
}

func StartBackgroundProcess(executable string, args ...string) error {
	command := exec.Command(executable, args...)
	command.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	if err := command.Start(); err != nil {
		return err
	}
	return command.Process.Release()
}
