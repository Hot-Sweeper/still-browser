package app.still.browser.web

import app.still.kit.*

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
    /** A site asking for a permission; [decide] answers it. [on] is the page it would be used on, for cookies across sites. */
    class Permission(val asked: Asked, val host: String, val on: String?, private val answer: (Boolean, Boolean) -> Unit) : Ask(GeckoResult()) {
        fun decide(allow: Boolean, remember: Boolean = false) = answer(allow, allow && remember)
    }
    class Colour(val value: String, val choices: List<String>, val prompt: PromptDelegate.ColorPrompt, result: GeckoResult<PromptResponse>) : Ask(result)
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

    /** Answers a permission line. */
    fun decide(current: Ask.Permission, allow: Boolean, remember: Boolean = false) {
        if (ask !== current) return
        ask = null
        current.decide(allow, remember)
    }

    fun askPermission(permission: Ask.Permission) {
        ask?.let { old -> ask = null; if (old is Ask.Permission) old.decide(false) else dismissOf(old)?.let { old.result.complete(it) } }
        ask = permission
    }

    private fun <T : Ask> show(make: (GeckoResult<PromptResponse>) -> T): GeckoResult<PromptResponse> {
        // A newer question replaces an unanswered one.
        ask?.let { old -> ask = null; if (old is Ask.Permission) old.decide(false) else dismissOf(old)?.let { old.result.complete(it) } }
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

    /** The page went away (another slot, another address): its wish to open a page goes with it. */
    fun leftPage() { if ((ask as? Ask.Permission)?.asked == Asked.Popup) dismiss() }

    fun dismiss() {
        val current = ask ?: return
        ask = null
        if (current is Ask.Permission) return current.decide(false)
        dismissOf(current)?.let { current.result.complete(it) }
    }

    private fun dismissOf(ask: Ask): PromptResponse? = when (ask) {
        is Ask.Alert -> ask.prompt.dismiss()
        is Ask.Confirm -> ask.prompt.dismiss()
        is Ask.Text -> ask.prompt.dismiss()
        is Ask.Choice -> ask.prompt.dismiss()
        is Ask.SaveLogin -> ask.request.dismiss()
        is Ask.PickLogin -> ask.request.dismiss()
        is Ask.Colour -> ask.prompt.dismiss()
        is Ask.Permission -> null
    }

    override fun onColorPrompt(session: GeckoSession, prompt: PromptDelegate.ColorPrompt): GeckoResult<PromptResponse> =
        show { Ask.Colour(prompt.defaultValue ?: "#000000", prompt.predefinedValues?.toList().orEmpty(), prompt, it) }

    /** A file field: Android's own picker, for the kinds of file the page takes. */
    override fun onFilePrompt(session: GeckoSession, prompt: PromptDelegate.FilePrompt): GeckoResult<PromptResponse> {
        val result = GeckoResult<PromptResponse>()
        val types = prompt.mimeTypes?.map { it.trim().lowercase() }?.filter { it.contains('/') }?.distinct().orEmpty()
        val intent = android.content.Intent(android.content.Intent.ACTION_GET_CONTENT)
            .addCategory(android.content.Intent.CATEGORY_OPENABLE)
            .setType(types.singleOrNull() ?: "*/*")
            .putExtra(android.content.Intent.EXTRA_ALLOW_MULTIPLE, prompt.type == PromptDelegate.FilePrompt.Type.MULTIPLE)
        if (types.size > 1) intent.putExtra(android.content.Intent.EXTRA_MIME_TYPES, types.toTypedArray())
        app.still.browser.Host.pickFiles(intent) { uris ->
            val context = app.still.browser.StillApp.instance
            result.complete(when {
                uris.isNullOrEmpty() -> prompt.dismiss()
                prompt.type == PromptDelegate.FilePrompt.Type.MULTIPLE -> prompt.confirm(context, uris.toTypedArray())
                else -> prompt.confirm(context, uris.first())
            })
        }
        return result
    }

    /** Date and time fields: Android's own pickers, in the theme's light or dark. */
    override fun onDateTimePrompt(session: GeckoSession, prompt: PromptDelegate.DateTimePrompt): GeckoResult<PromptResponse> {
        val result = GeckoResult<PromptResponse>()
        val activity = app.still.browser.Host.activity ?: return GeckoResult.fromValue(prompt.dismiss())
        DateTimePicker.show(activity, prompt) { value -> result.complete(if (value == null) prompt.dismiss() else prompt.confirm(value)) }
        return result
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

    /** A page opening another one that you did not tap for (what you tap opens by itself): it asks, from the page you look at only. */
    override fun onPopupPrompt(session: GeckoSession, prompt: PromptDelegate.PopupPrompt): GeckoResult<PromptResponse> {
        val slots = app.still.browser.StillApp.instance.slots
        val site = slots.currentSlot.takeIf { it.session === session }?.host
        if (site.isNullOrEmpty() || ask != null) return GeckoResult.fromValue(prompt.confirm(AllowOrDeny.DENY))
        val result = GeckoResult<PromptResponse>()
        askPermission(Ask.Permission(Asked.Popup, site, null) { allow, _ -> result.complete(prompt.confirm(if (allow) AllowOrDeny.ALLOW else AllowOrDeny.DENY)) })
        return result
    }

    override fun onBeforeUnloadPrompt(session: GeckoSession, prompt: PromptDelegate.BeforeUnloadPrompt): GeckoResult<PromptResponse> =
        GeckoResult.fromValue(prompt.confirm(AllowOrDeny.ALLOW))

    private fun hostOf(origin: String?) =
        runCatching { android.net.Uri.parse(origin).host ?: "" }.getOrDefault("").removePrefix("www.")
}
