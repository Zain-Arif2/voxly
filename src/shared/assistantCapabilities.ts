import type { AssistantCapabilityState } from "./contracts.ts";
import type { VoiceLanguage } from "./voiceIntent.ts";

export function formatAssistantCapabilities(
  language: VoiceLanguage,
  capabilities: AssistantCapabilityState,
): string {
  if (language === "urdu") {
    const items = [
      "بولی ہوئی بات کو صاف تحریر میں بدلنا۔",
      "ای میل، پیغام اور دستاویز لکھنے، دوبارہ لکھنے اور خلاصہ بنانے میں مدد۔",
      ...(capabilities.gmailConnected ? ["Gmail میں ای میل ڈرافٹ بنانا؛ Voxly ای میل خود نہیں بھیجتا۔"] : []),
      ...(capabilities.googleReconnectNeeded
        ? ["Google تک رسائی ختم ہو گئی ہے؛ Calendar اور Gmail دوبارہ استعمال کرنے کے لیے Settings میں reconnect کریں۔"]
        : []),
      ...(capabilities.meetingDetectionEnabled
        ? ["فعال ہونے پر میٹنگ کا پتا لگانا اور ریکارڈنگ و نوٹس شروع کرنے میں مدد۔"]
        : []),
      ...(capabilities.calendarConnected ? ["منسلک Google Calendar کے آنے والے ایونٹس دیکھنا۔"] : []),
    ];
    return `Voxly یہ کام کر سکتا ہے:\n${items.map((item) => `- ${item}`).join("\n")}`;
  }
  if (language === "roman-urdu") {
    const items = [
      "Boli hui baat ko saaf likhai mein badalna.",
      "Email, message aur document likhne, rewrite karne aur summary banane mein madad.",
      ...(capabilities.gmailConnected ? ["Gmail mein email draft banana; Voxly email khud nahi bhejta."] : []),
      ...(capabilities.googleReconnectNeeded
        ? ["Google access khatam ho gaya hai; Calendar aur Gmail ke liye Settings mein reconnect karein."]
        : []),
      ...(capabilities.meetingDetectionEnabled
        ? ["Enabled honay par meeting detect karna aur recording aur notes shuru karne mein madad."]
        : []),
      ...(capabilities.calendarConnected ? ["Connected Google Calendar ke upcoming events dekhna."] : []),
    ];
    return `Voxly yeh kaam kar sakta hai:\n${items.map((item) => `- ${item}`).join("\n")}`;
  }
  const items = [
    "Use voice dictation to turn speech into clean, usable text.",
    "Write, rewrite, polish, and summarize emails, messages, and documents.",
    ...(capabilities.gmailConnected ? ["Create Gmail drafts; Voxly never sends email automatically."] : []),
    ...(capabilities.googleReconnectNeeded
      ? ["Google access expired. Reconnect in Settings to restore Calendar and Gmail features."]
      : []),
    ...(capabilities.meetingDetectionEnabled
      ? ["Detect meetings and help start recording and notes when meeting detection is enabled."]
      : []),
    ...(capabilities.calendarConnected ? ["View upcoming events from connected Google Calendar."] : []),
  ];
  return `Voxly can:\n${items.map((item) => `- ${item}`).join("\n")}`;
}
