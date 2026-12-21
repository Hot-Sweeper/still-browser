// Debug builds only (src/debug): a test computer's sync service over plain http, which listens on
// its own 127.0.0.1 and takes no other Host: `adb reverse tcp:4750 tcp:4750` (the same port on both
// sides), then Connect a device with http://127.0.0.1:4750. A release build compiles src/release/
// instead, which names none.
package app.still.kit.sync

internal val debugHosts: Set<String> = setOf("127.0.0.1")
