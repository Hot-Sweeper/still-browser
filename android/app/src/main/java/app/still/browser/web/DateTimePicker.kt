package app.still.browser.web

import app.still.kit.*

import android.app.Activity
import android.app.DatePickerDialog
import android.app.TimePickerDialog
import android.content.DialogInterface
import android.text.format.DateFormat
import app.still.browser.R
import org.mozilla.geckoview.GeckoSession.PromptDelegate.DateTimePrompt
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.LocalTime
import java.time.YearMonth
import java.time.format.DateTimeFormatter
import java.time.temporal.IsoFields
import java.time.temporal.WeekFields

/**
 * Date, time, month and week fields use Android's pickers (in the theme's
 * light or dark), with Clear for fields that may be empty. The answer is
 * the field's own format: 2026-12-14, 18:30, 2026-12, 2026-W51.
 */
object DateTimePicker {
    fun show(activity: Activity, prompt: DateTimePrompt, done: (String?) -> Unit) {
        var answered = false
        fun answer(value: String?) { if (!answered) { answered = true; done(value) } }
        val dark = app.still.kit.theme(app.still.browser.StillApp.instance.store.theme,
            (activity.resources.configuration.uiMode and android.content.res.Configuration.UI_MODE_NIGHT_MASK) == android.content.res.Configuration.UI_MODE_NIGHT_YES).dark
        val style = if (dark) android.R.style.Theme_DeviceDefault_Dialog_Alert else android.R.style.Theme_DeviceDefault_Light_Dialog_Alert
        val value = prompt.defaultValue.orEmpty()
        val now = LocalDateTime.now()

        fun pickTime(start: LocalTime, then: (LocalTime) -> Unit) {
            val dialog = TimePickerDialog(activity, style, { _, h, m -> then(LocalTime.of(h, m)) }, start.hour, start.minute, DateFormat.is24HourFormat(activity))
            dialog.setOnCancelListener { answer(null) }
            dialog.setButton(DialogInterface.BUTTON_NEUTRAL, activity.getString(R.string.clear)) { _, _ -> answer("") }
            dialog.show()
        }

        fun pickDate(start: LocalDate, then: (LocalDate) -> Unit) {
            val dialog = DatePickerDialog(activity, style, { _, y, m, d -> then(LocalDate.of(y, m + 1, d)) }, start.year, start.monthValue - 1, start.dayOfMonth)
            runCatching { prompt.minValue?.takeIf { it.isNotBlank() }?.let { dialog.datePicker.minDate = epoch(LocalDate.parse(it.take(10))) } }
            runCatching { prompt.maxValue?.takeIf { it.isNotBlank() }?.let { dialog.datePicker.maxDate = epoch(LocalDate.parse(it.take(10))) } }
            dialog.setOnCancelListener { answer(null) }
            dialog.setButton(DialogInterface.BUTTON_NEUTRAL, activity.getString(R.string.clear)) { _, _ -> answer("") }
            dialog.show()
        }

        when (prompt.type) {
            DateTimePrompt.Type.TIME -> pickTime(runCatching { LocalTime.parse(value) }.getOrDefault(now.toLocalTime())) {
                answer(it.format(DateTimeFormatter.ofPattern("HH:mm")))
            }
            DateTimePrompt.Type.MONTH -> pickDate(runCatching { YearMonth.parse(value).atDay(1) }.getOrDefault(now.toLocalDate())) {
                answer(YearMonth.from(it).toString())
            }
            DateTimePrompt.Type.WEEK -> pickDate(runCatching { weekStart(value) }.getOrDefault(now.toLocalDate())) {
                answer("%04d-W%02d".format(it.get(IsoFields.WEEK_BASED_YEAR), it.get(IsoFields.WEEK_OF_WEEK_BASED_YEAR)))
            }
            DateTimePrompt.Type.DATETIME_LOCAL -> {
                val start = runCatching { LocalDateTime.parse(value) }.getOrDefault(now)
                pickDate(start.toLocalDate()) { day ->
                    pickTime(start.toLocalTime()) { time -> answer(LocalDateTime.of(day, time).format(DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm"))) }
                }
            }
            else -> pickDate(runCatching { LocalDate.parse(value) }.getOrDefault(now.toLocalDate())) { answer(it.toString()) }
        }
    }

    private fun epoch(day: LocalDate) = day.atStartOfDay(java.time.ZoneId.systemDefault()).toInstant().toEpochMilli()

    private fun weekStart(value: String): LocalDate {
        val (year, week) = value.split("-W").map { it.toInt() }
        return LocalDate.of(year, 1, 4).with(IsoFields.WEEK_OF_WEEK_BASED_YEAR, week.toLong()).with(WeekFields.ISO.dayOfWeek(), 1)
    }
}
