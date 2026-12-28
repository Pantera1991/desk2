package expo.modules.deskcalls

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/**
 * Unexported receiver for the notification's "Decline" action button.
 * Cancels all ringing notifications and closes DeskRingActivity without waking or unlocking MainActivity.
 */
class DeskCallActionReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    if (intent.action != DeskCallsModule.ACTION_DECLINE_CALL) return
    val ringId = intent.getStringExtra("ringId").orEmpty()
    DeskCallsModule.handleDeclineFromNotification(context, ringId)
  }
}
