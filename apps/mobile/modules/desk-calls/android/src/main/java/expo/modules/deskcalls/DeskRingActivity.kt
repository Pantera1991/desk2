package expo.modules.deskcalls

import android.app.Activity
import android.app.KeyguardManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.TypedValue
import android.view.Gravity
import android.view.WindowManager
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView

/**
 * Lock-screen-safe full-screen incoming call prompt. Shows only the generic call text
 * (never chats, transcripts, or approvals), requires keyguard unlock before opening Desk,
 * and delivers a single answer/decline decision so the app starts the call directly without
 * asking for a second "Answer" tap.
 */
class DeskRingActivity : Activity() {
  private val handler = Handler(Looper.getMainLooper())
  private val autoFinish = Runnable { finish() }
  private var ringId: String = ""
  private var acted = false
  private var answerBtn: Button? = null
  private var declineBtn: Button? = null
  private val dismissReceiver = object : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
      if (intent.action == DeskCallsModule.ACTION_DISMISS_RING) finish()
    }
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
      setShowWhenLocked(true)
      setTurnScreenOn(true)
    } else {
      @Suppress("DEPRECATION")
      window.addFlags(
        WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or
          WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON or
          WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON
      )
    }
    window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)

    ringId = intent.getStringExtra("ringId").orEmpty()
    val filter = IntentFilter(DeskCallsModule.ACTION_DISMISS_RING)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      registerReceiver(dismissReceiver, filter, Context.RECEIVER_NOT_EXPORTED)
    } else {
      @Suppress("UnspecifiedRegisterReceiverFlag")
      registerReceiver(dismissReceiver, filter)
    }
    handler.postDelayed(autoFinish, 60_000L)

    if (intent.getStringExtra("directAction") == "answer") {
      performAnswer()
      return
    }

    val titleText = intent.getStringExtra("title").orEmpty().ifBlank { "Desk" }
    val bodyText = intent.getStringExtra("body").orEmpty().ifBlank { "Połączenie przychodzące." }
    val polish = resources.configuration.locales[0]?.language == "pl"

    val root = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      gravity = Gravity.CENTER
      setBackgroundColor(Color.parseColor("#0A0A0B"))
      setPadding(dp(28), dp(48), dp(28), dp(48))
    }

    val badge = TextView(this).apply {
      text = titleText
      setTextColor(Color.parseColor("#8FA1B3"))
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f)
      gravity = Gravity.CENTER
    }
    val headline = TextView(this).apply {
      text = bodyText
      setTextColor(Color.WHITE)
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 24f)
      typeface = Typeface.DEFAULT_BOLD
      gravity = Gravity.CENTER
      setPadding(0, dp(16), 0, dp(40))
    }
    val buttons = LinearLayout(this).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER
    }
    val openBtn = pillButton(if (polish) "Odbierz" else "Answer", Color.parseColor("#2E7D32")) {
      performAnswer()
    }
    val dismissBtn = pillButton(if (polish) "Odrzuć" else "Decline", Color.parseColor("#C62828")) {
      performDecline()
    }
    answerBtn = openBtn
    declineBtn = dismissBtn
    buttons.addView(dismissBtn, LinearLayout.LayoutParams(0, dp(56), 1f).apply { marginEnd = dp(12) })
    buttons.addView(openBtn, LinearLayout.LayoutParams(0, dp(56), 1f).apply { marginStart = dp(12) })

    root.addView(badge)
    root.addView(headline)
    root.addView(buttons, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT))
    setContentView(root)
  }

  override fun onNewIntent(intent: Intent?) {
    super.onNewIntent(intent)
    if (intent == null) return
    setIntent(intent)
    val nextId = intent.getStringExtra("ringId").orEmpty()
    if (nextId.isNotBlank()) ringId = nextId
    if (intent.getStringExtra("directAction") == "answer") {
      performAnswer()
    }
  }

  private fun setButtonsEnabled(enabled: Boolean) {
    answerBtn?.isEnabled = enabled
    declineBtn?.isEnabled = enabled
    val alpha = if (enabled) 1f else 0.5f
    answerBtn?.alpha = alpha
    declineBtn?.alpha = alpha
  }

  private fun performAnswer() {
    if (acted) return
    acted = true
    setButtonsEnabled(false)
    DeskCallsModule.dismissAllCallNotifications(this, ringId)
    val launch = packageManager.getLaunchIntentForPackage(packageName)?.apply {
      addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_REORDER_TO_FRONT)
    }
    val finishAnswer = {
      DeskCallsModule.recordAndEmitAction(this, "answer", ringId)
      if (launch != null) startActivity(launch)
      finish()
    }
    val km = getSystemService(Context.KEYGUARD_SERVICE) as KeyguardManager
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && km.isKeyguardLocked) {
      km.requestDismissKeyguard(this, object : KeyguardManager.KeyguardDismissCallback() {
        override fun onDismissSucceeded() {
          finishAnswer()
        }
        override fun onDismissCancelled() {
          if (intent.getStringExtra("directAction") == "answer") {
            finish()
          } else {
            acted = false
            setButtonsEnabled(true)
          }
        }
        override fun onDismissError() {
          if (intent.getStringExtra("directAction") == "answer") {
            finish()
          } else {
            acted = false
            setButtonsEnabled(true)
          }
        }
      })
    } else {
      finishAnswer()
    }
  }

  private fun performDecline() {
    if (acted) return
    acted = true
    setButtonsEnabled(false)
    DeskCallsModule.handleDeclineFromNotification(this, ringId)
    finish()
  }

  override fun onDestroy() {
    try { unregisterReceiver(dismissReceiver) } catch (_: Exception) {}
    handler.removeCallbacks(autoFinish)
    super.onDestroy()
  }

  private fun pillButton(label: String, color: Int, onClick: () -> Unit): Button = Button(this).apply {
    text = label
    setTextColor(Color.WHITE)
    isAllCaps = false
    setTextSize(TypedValue.COMPLEX_UNIT_SP, 16f)
    background = GradientDrawable().apply {
      setColor(color)
      cornerRadius = dp(26).toFloat()
    }
    setOnClickListener { onClick() }
  }

  private fun dp(value: Int): Int =
    TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, value.toFloat(), resources.displayMetrics).toInt()
}
