package dev.greprepapp.app.testing

import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.SemanticsNodeInteraction
import org.junit.Assert.assertEquals

/**
 * Текст узла без разницы между пробелом и неразрывным: «красивый» перенос тренировки (#142) связывает два последних слова
 * неразрывным пробелом там, где иначе осталось бы одно слово в строке, — от ширины экрана. Диктор читает их одинаково,
 * поэтому сообщение сверяется по словам, а не по виду пробела.
 */
fun SemanticsNodeInteraction.assertShownText(expected: String): SemanticsNodeInteraction {
    val shown =
        fetchSemanticsNode()
            .config
            .getOrElse(SemanticsProperties.Text) { emptyList() }
            .joinToString(" ") { it.text.replace('\u00a0', ' ') }
    assertEquals(expected.replace('\u00a0', ' '), shown)
    return this
}

/** Узел с этим текстом, где пробел и неразрывный пробел не различаются (тире в тренировке, #142). */
fun hasShownText(text: String): SemanticsMatcher =
    SemanticsMatcher("текст «$text» без учёта вида пробела") { node ->
        node.config.getOrNull(SemanticsProperties.Text)?.any { it.text.replace('\u00a0', ' ') == text.replace('\u00a0', ' ') } == true
    }
