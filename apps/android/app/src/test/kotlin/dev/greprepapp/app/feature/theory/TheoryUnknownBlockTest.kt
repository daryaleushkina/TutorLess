package dev.greprepapp.app.feature.theory

import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import dev.greprepapp.api.ApiJson
import dev.greprepapp.api.models.TheoryArticle
import dev.greprepapp.app.feature.theory.TheoryViewModel.Content
import dev.greprepapp.app.feature.theory.TheoryViewModel.UiState
import dev.greprepapp.app.testing.createAppComposeRule
import dev.greprepapp.design.GpTheme
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * TheoryBlock.kind — открытая строка: блок вида, который появился на сервере позже этой версии приложения, со своими
 * полями, не ломает разбор ответа и пропускается на экране, а статья остаётся.
 */
@RunWith(RobolectricTestRunner::class)
@Config(qualifiers = "ru")
class TheoryUnknownBlockTest {
    @get:Rule val compose = createAppComposeRule()

    private val json =
        """
        {"topicId":"contrast-signals","title":{"ru":"Слова-сигналы контраста","en":"Contrast signal words"},
         "section":"verbal","minutes":2,
         "sections":[{"id":"flip","title":{"ru":"Сигнал","en":"Signal"},"blocks":[
           {"kind":"video","url":"https://example.invalid/clip.mp4","duration":30},
           {"kind":"text","text":{"ru":"Абзац после нового блока.","en":"A paragraph after the new block."}},
           {"kind":"traps"}
         ]}]}
        """.trimIndent()

    @Test fun unknownKindIsSkippedAndTheArticleStays() {
        val article = ApiJson.decodeFromString(TheoryArticle.serializer(), json)
        assertEquals(
            listOf("video", TheoryKind.TEXT, TheoryKind.TRAPS),
            article.sections
                .single()
                .blocks
                .map { it.kind },
        )
        compose.setContent { GpTheme { TheoryContent(UiState(Content.Ready(article)), TheoryActions()) } }
        compose.onNodeWithTag("theory.title").assertTextContains("Слова-сигналы контраста")
        compose.onAllNodes(hasText("Абзац после нового блока.")).assertCountEquals(1)
        // Блок известного вида без своих полей тоже пропускается — пустой карточки нет.
        compose.onAllNodesWithTag("theory.traps").assertCountEquals(0)
    }
}
