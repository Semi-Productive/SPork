package com.superproductivity.superproductivity.widget

import android.content.Context
import android.os.Build
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.runner.AndroidJUnit4
import org.junit.After
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith

/**
 * The in-process half of the Today widget's boundary redraw: each arm replaces the
 * pending timer, so a session of edits redraws once at the boundary, not once per
 * edit. The alarm half and the redraw itself need a home screen and are left to the
 * phone walkthrough.
 *
 * Run: ./gradlew :app:connectedPlayDebugAndroidTest (emulator/device required).
 */
@RunWith(AndroidJUnit4::class)
class WidgetBoundaryRefreshInstrumentedTest {

    private val context: Context = InstrumentationRegistry.getInstrumentation().targetContext

    private val minute = 60_000L

    @Before
    fun requireHasCallbacks() {
        // Handler.hasCallbacks is API 29+; CI's emulator is API 35.
        assumeTrue(Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q)
    }

    @After
    fun cancel() {
        WidgetBoundaryRefresh.cancel(context)
    }

    @Test
    fun aNewArmReplacesThePendingTimer() {
        val atMs = System.currentTimeMillis() + 5 * minute
        WidgetBoundaryRefresh.schedule(context, atMs)
        val first = WidgetBoundaryRefresh.timer
        WidgetBoundaryRefresh.schedule(context, atMs + minute)
        val second = WidgetBoundaryRefresh.timer

        assertNotNull(first)
        assertNotNull(second)
        assertFalse(WidgetBoundaryRefresh.handler.hasCallbacks(first!!))
        assertTrue(WidgetBoundaryRefresh.handler.hasCallbacks(second!!))
    }

    @Test
    fun cancellingRemovesThePendingTimer() {
        WidgetBoundaryRefresh.schedule(context, System.currentTimeMillis() + 5 * minute)
        val pending = WidgetBoundaryRefresh.timer

        WidgetBoundaryRefresh.cancel(context)

        assertNotNull(pending)
        assertFalse(WidgetBoundaryRefresh.handler.hasCallbacks(pending!!))
        assertNull(WidgetBoundaryRefresh.timer)
    }

    @Test
    fun aBoundaryFifteenMinutesAwayOrMoreGetsNoTimer() {
        WidgetBoundaryRefresh.schedule(context, System.currentTimeMillis() + 5 * minute)
        val near = WidgetBoundaryRefresh.timer

        WidgetBoundaryRefresh.schedule(context, System.currentTimeMillis() + 60 * minute)

        assertNotNull(near)
        assertFalse(WidgetBoundaryRefresh.handler.hasCallbacks(near!!))
        assertNull(WidgetBoundaryRefresh.timer)
    }
}
