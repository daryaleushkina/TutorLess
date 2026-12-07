package dev.greprepapp.app.feature.training

import dev.greprepapp.api.models.GivenAnswer
import dev.greprepapp.api.models.TrainingFinish
import dev.greprepapp.app.testing.Fixtures
import org.junit.Assert.assertEquals
import org.junit.Test

/** «Что повторить» знает, у какой темы есть теория: признак приходит с каждым заданием темы. */
class TopicReviewTheoryTest {
    @Test fun topicHasTheoryWhenAnyOfItsQuestionsSaysSo() {
        val withTheory = Fixtures.tc1.copy(hasTheory = true, theoryMinutes = 4)
        val sameTopicOld = Fixtures.tc1.copy(id = "00000000-0000-4000-8000-0000000000aa", hasTheory = null)
        val training =
            StoredTraining(
                session = Fixtures.session(sameTopicOld, withTheory, Fixtures.tc3.copy(hasTheory = false)),
                startedAtMillis = 0,
                answers =
                    (0..2).associateWith { GivenAnswer(it, listOf("B"), false, false, "2026-10-06T09:02:00Z", 1000).toRecordedAnswer() },
                finish = TrainingFinish(finishedAt = "2026-10-06T09:05:00Z", timedOut = false),
            )
        val review = TrainingRules.result(training).review.associate { it.topicId to (it.hasTheory to it.theoryMinutes) }
        assertEquals(mapOf(Fixtures.tc1.topicId to (true to 4), Fixtures.tc3.topicId to (false to null)), review)
    }
}
