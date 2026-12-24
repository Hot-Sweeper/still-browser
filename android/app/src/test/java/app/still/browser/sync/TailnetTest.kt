package app.still.browser.sync

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.net.InetAddress

/** Pairing hands over every password: only a device on the tailnet may be the other side. */
class TailnetTest {
    private fun at(address: String) = onTailnet(InetAddress.getByName(address))

    @Test fun tailscaleAddressesPass() {
        for (address in listOf("100.64.0.1", "100.101.102.103", "100.127.255.254", "fd7a:115c:a1e0::1", "fd7a:115c:a1e0:ab12::6501")) assertTrue(address, at(address))
    }

    @Test fun everyOtherAddressIsRefused() {
        for (address in listOf("127.0.0.1", "10.0.2.2", "192.168.1.20", "100.63.255.255", "100.128.0.1", "8.8.8.8", "::1", "2606:4700::1111", "fd7a:115c:a1e1::1")) assertFalse(address, at(address))
    }
}
