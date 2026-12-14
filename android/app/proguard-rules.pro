# Still's own classes stay readable in crash traces; GeckoView ships its own rules.
-keep class app.still.browser.** { *; }
-keepattributes SourceFile,LineNumberTable
