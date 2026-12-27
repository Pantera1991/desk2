package expo.modules.deskiroh

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PhoneEarsTest {
  private fun EarSound.frames(range: IntRange) = range.forEach { add(it, shortArrayOf(it.toShort()), 1) }
  private fun EarSound.Sentence.heard() = generateSequence { sound.poll() }.map { if (it.isEmpty()) -1 else it[0].toInt() }.toList()

  @Test
  fun aSentenceHasTheSoundFromBeforeTheOrderAndEndsWithIt() {
    val sound = EarSound(keep = 10)
    sound.frames(0..19)
    val sentence = sound.open(1, 12)!!
    sound.frames(20..22)
    sound.close(1)
    sound.frames(23..24)
    assertEquals((12..22).toList() + -1, sentence.heard())
    assertTrue(sentence.ended)
  }

  @Test
  fun aSentenceWithoutItsBeginningIsNotRecognized() {
    val sound = EarSound(keep = 10)
    assertNull(sound.open(1, 0))
    sound.frames(0..19)
    assertNull(sound.open(2, 9))
    assertEquals(10, sound.open(3, 10)!!.heard().size)
  }

  @Test
  fun muteAndTheNextSentenceEndTheOneThatIsOpen() {
    val sound = EarSound()
    sound.frames(0..3)
    val first = sound.open(1, 3)!!
    val second = sound.open(2, 2)!!
    assertEquals(listOf(3, -1), first.heard())
    sound.close(1)
    assertFalse(second.ended)
    sound.clear()
    assertEquals(listOf(2, 3, -1), second.heard())
    assertNull(sound.open(3, 3))
  }

  @Test
  fun wordsComeFromPiecesOrFromTheLastPartialResult() {
    val pieces = EarWords().apply {
      partial("raz"); piece("raz dwa trzy"); partial("sprawdź"); piece(" sprawdź testy ")
    }
    assertEquals("raz dwa trzy sprawdź testy", pieces.all())
    // What Google sends for a session without segments: the words as partial results and an empty end.
    val empty = EarWords().apply { partial("raz dwa"); partial("raz dwa trzy"); partial(""); piece(null) }
    assertEquals("raz dwa trzy", empty.all())
    assertEquals("", EarWords().all())
  }

  @Test
  fun aMessageFitsInOneFrameOfDesk() {
    assertArrayEquals(byteArrayOf(1, 0, 0, 1, 2, 't'.code.toByte()), PhoneEars.message(PhoneEars.WORDS, 258, "t"))
    val tooLong = PhoneEars.message(PhoneEars.WORDS, 1, "ż".repeat(501))
    assertArrayEquals(byteArrayOf(3, 0, 0, 0, 1), tooLong)
  }

  @Test
  fun theRecognitionOnTheDeviceComesFirstAndTheComputerLast() {
    assertEquals(EarPlace.DEVICE, EarPlace.of(device = true, service = true))
    assertEquals(EarPlace.DEVICE, EarPlace.of(device = true, service = false))
    assertEquals(EarPlace.SERVICE, EarPlace.of(device = false, service = true))
    assertEquals(EarPlace.NONE, EarPlace.of(device = false, service = false))
  }

  @Test
  fun aLanguageWithoutARegionStandsForAll() {
    assertTrue(speaks(listOf("en-US", "pl_PL"), "pl-PL"))
    assertTrue(speaks(listOf("pl"), "pl-PL"))
    assertFalse(speaks(listOf("en-US", "pt-PT"), "pl-PL"))
  }
}
