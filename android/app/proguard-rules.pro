# Still's own classes stay readable in crash traces; GeckoView ships its own rules.
-keep class app.still.browser.** { *; }
-keepattributes SourceFile,LineNumberTable

# LiteRT-LM (Gemma on the phone) reaches its Kotlin classes from native code and reads JSON with Gson.
-keep class com.google.ai.edge.litertlm.** { *; }
-keep class com.google.ai.edge.litert.** { *; }
-dontwarn com.google.ai.edge.**
