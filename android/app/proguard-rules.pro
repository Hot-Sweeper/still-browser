# Still's own classes stay readable in crash traces; GeckoView ships its own rules.
-keep class app.still.browser.** { *; }
-keepattributes SourceFile,LineNumberTable

# LiteRT-LM (Gemma on the phone) reaches its Kotlin classes from native code and reads JSON with Gson.
-keep class com.google.ai.edge.litertlm.** { *; }
-keep class com.google.ai.edge.litert.** { *; }
-dontwarn com.google.ai.edge.**

# The live status bar reads GeckoView's display (no public getter) to take a
# small picture of the page's top edge each frame (ui/Browser.kt liveEdgeOf).
-keepclassmembers class org.mozilla.geckoview.GeckoView { *** mDisplay; }
-keepclassmembers class org.mozilla.geckoview.GeckoView$Display { *** mDisplay; }
