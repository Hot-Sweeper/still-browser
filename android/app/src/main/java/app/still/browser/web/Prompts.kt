package app.still.browser.web

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import org.mozilla.geckoview.AllowOrDeny
import org.mozilla.geckoview.Autocomplete
import org.mozilla.geckoview.GeckoResult
import org.mozilla.geckoview.GeckoSession
import org.mozilla.geckoview.GeckoSession.PromptDelegate
import org.mozilla.geckoview.GeckoSession.PromptDelegate.PromptResponse

/** A question a page asks, waiting for an answer on screen. */
sealed class Ask(val result: GeckoResult<PromptResponse>) {
    class Alert(val message: String, val prompt: PromptDelegate.AlertPrompt, result: GeckoResult<PromptResponse>) : Ask(result)
    class Confirm(val message: String, val prompt: PromptDelegate.ButtonPrompt, result: GeckoResult<PromptResponse>) : Ask(result)
    class Text(val message: String, val value: String, val prompt: PromptDelegate.TextPrompt, result: GeckoResult<PromptResponse>) : Ask(result)
    class Choice(val prompt: PromptDelegate.ChoicePrompt, result: GeckoResult<PromptResponse>) : Ask(result)
    class SaveLogin(val host: String, val request: PromptDelegate.AutocompleteRequest<Autocomplete.LoginSaveOption>, result: GeckoResult<PromptResponse>) : Ask(result)
    class PickLogin(val host: String, val request: PromptDelegate.AutocompleteRequest<Autocomplete.LoginSelectOption>, result: GeckoResult<PromptResponse>) : Ask(result)
}

class Prompts : PromptDelegate {
    var ask by mutableStateOf<Ask?>(null)
        private set

    fun answer(response: PromptResponse) {
        val current = ask ?: return
        ask = null
        current.result.complete(response)
    }

    private fun <T : Ask> show(make: (GeckoResult<PromptResponse>) -> T): GeckoResult<PromptResponse> {
        // A newer question replaces an unanswered one.
        ask?.let { old -> ask = null; dismissOf(old)?.let { old.result.complete(it) } }
        val result = GeckoResult<PromptResponse>()
        ask = make(result)
        return result
    }

    /** A page's own Share button (navigator.share): Android's share sheet. */
    override fun onSharePrompt(session: GeckoSession, prompt: PromptDelegate.SharePrompt): GeckoResult<PromptResponse> {
        val body = listOfNotNull(prompt.text?.takeIf { it.isNotBlank() }, prompt.uri?.takeIf { it.isNotBlank() }).joinToString("\n")
        if (body.isEmpty()) return GeckoResult.fromValue(prompt.confirm(PromptDelegate.SharePrompt.Result.FAILURE))
        val send = android.content.Intent(android.content.Intent.ACTION_SEND).setType("text/plain")
            .putExtra(android.content.Intent.EXTRA_TEXT, body)
        prompt.title?.takeIf { it.isNotBlank() }?.let { send.putExtra(android.content.Intent.EXTRA_SUBJECT, it) }
        val shared = runCatching {
            val context = app.still.browser.StillApp.instance
            context.startActivity(android.content.Intent.createChooser(send, null).addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK))
        }.isSuccess
        return GeckoResult.fromValue(prompt.confirm(if (shared) PromptDelegate.SharePrompt.Result.SUCCESS else PromptDelegate.SharePrompt.Result.FAILURE))
    }

    fun dismiss() {
        val current = ask ?: return
        ask = null
        dismissOf(current)?.let { current.result.complete(it) }
    }

    private fun dismissOf(ask: Ask): PromptResponse? = when (ask) {
        is Ask.Alert -> ask.prompt.dismiss()
        is Ask.Confirm -> ask.prompt.dismiss()
        is Ask.Text -> ask.prompt.dismiss()
        is Ask.Choice -> ask.prompt.dismiss()
        is Ask.SaveLogin -> ask.request.dismiss()
        is Ask.PickLogin -> ask.request.dismiss()
    }

    override fun onAlertPrompt(session: GeckoSession, prompt: PromptDelegate.AlertPrompt) =
        show { Ask.Alert(prompt.message ?: "", prompt, it) }

    override fun onButtonPrompt(session: GeckoSession, prompt: PromptDelegate.ButtonPrompt) =
        show { Ask.Confirm(prompt.message ?: "", prompt, it) }

    override fun onTextPrompt(session: GeckoSession, prompt: PromptDelegate.TextPrompt) =
        show { Ask.Text(prompt.message ?: "", prompt.defaultValue ?: "", prompt, it) }

    override fun onChoicePrompt(session: GeckoSession, prompt: PromptDelegate.ChoicePrompt) =
        show { Ask.Choice(prompt, it) }

    override fun onLoginSave(session: GeckoSession, request: PromptDelegate.AutocompleteRequest<Autocomplete.LoginSaveOption>) =
        show { Ask.SaveLogin(hostOf(request.options.firstOrNull()?.value?.origin), request, it) }

    override fun onLoginSelect(session: GeckoSession, request: PromptDelegate.AutocompleteRequest<Autocomplete.LoginSelectOption>) =
        show { Ask.PickLogin(hostOf(request.options.firstOrNull()?.value?.origin), request, it) }

    override fun onPopupPrompt(session: GeckoSession, prompt: PromptDelegate.PopupPrompt): GeckoResult<PromptResponse> =
        GeckoResult.fromValue(prompt.confirm(AllowOrDeny.ALLOW))

    override fun onBeforeUnloadPrompt(session: GeckoSession, prompt: PromptDelegate.BeforeUnloadPrompt): GeckoResult<PromptResponse> =
        GeckoResult.fromValue(prompt.confirm(AllowOrDeny.ALLOW))

    private fun hostOf(origin: String?) =
        runCatching { android.net.Uri.parse(origin).host ?: "" }.getOrDefault("").removePrefix("www.")
}
