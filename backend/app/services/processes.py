"""Whether another process on this computer is still running."""

import os
import sys

# Windows names: the right to wait on a process, a wait that found it still running, and the error
# for a process this account may not open.
SYNCHRONIZE = 0x00100000
WAIT_TIMEOUT = 0x102
ACCESS_DENIED = 5


def is_running(pid: int) -> bool:
    """True while process `pid` runs. On Windows `os.kill(pid, 0)` cannot ask this, because it
    would signal the process instead."""
    if sys.platform == "win32":
        import ctypes

        kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        kernel32.OpenProcess.restype = ctypes.c_void_p
        handle = kernel32.OpenProcess(SYNCHRONIZE, False, pid)
        if not handle:
            return ctypes.get_last_error() == ACCESS_DENIED
        try:
            return kernel32.WaitForSingleObject(ctypes.c_void_p(handle), 0) == WAIT_TIMEOUT
        finally:
            kernel32.CloseHandle(ctypes.c_void_p(handle))
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True
