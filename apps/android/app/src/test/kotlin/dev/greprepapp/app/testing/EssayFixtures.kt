package dev.greprepapp.app.testing

import dev.greprepapp.api.models.Essay
import dev.greprepapp.api.models.EssayBand
import dev.greprepapp.api.models.EssayEvaluation
import dev.greprepapp.api.models.EssayKind
import dev.greprepapp.api.models.EssayList
import dev.greprepapp.api.models.EssayQuota
import dev.greprepapp.api.models.EssayRewrite
import dev.greprepapp.api.models.EssayRewriteApplied
import dev.greprepapp.api.models.EssaySummary
import dev.greprepapp.api.models.EssayTip
import dev.greprepapp.api.models.EssayTipKind
import dev.greprepapp.api.models.EssayTopic
import dev.greprepapp.api.models.EssayTopics
import java.math.BigDecimal
import java.net.URI

/**
 * Эссе для тестов: свои темы и образец текста из макета X9–X10 (design/night-studio/essay-x10/common.js), ни одного
 * эссе настоящих людей. Время — полдень UTC: дата «до 14 января» одна и та же в любом часовом поясе машины.
 */
object EssayFixtures {
    const val INSTRUCTIONS =
        "Write a response in which you discuss the extent to which you agree or disagree with the statement and explain your reasoning."

    val topics =
        listOf(
            EssayTopic(
                "local-languages",
                "Governments should spend more on keeping local languages alive than on teaching one global language.",
                INSTRUCTIONS,
            ),
            EssayTopic(
                "outsider-discoveries",
                "The most important discoveries usually come from people working outside the recognized experts of a field.",
                INSTRUCTIONS,
            ),
            EssayTopic(
                "car-free-centers",
                "A city that closes its center to cars becomes a better place to live for everyone.",
                INSTRUCTIONS,
            ),
        )

    val quota = EssayQuota(limit = 20, used = 3, remaining = 17, resetsAt = "2027-01-14T12:00:00Z")

    val essayTopics =
        EssayTopics(topics, URI("https://www.ets.org/gre/test-takers/general-test/prepare/content/analytical-writing.html"), quota)

    val paragraphs =
        listOf(
            "Closing a city center to cars is usually presented as simple gain: cleaner air, quieter streets, " +
                "safer crossings. I agree that most residents benefit, but the claim that everyone does goes too far, " +
                "and the exceptions matter for how such a policy should be designed.",
            "The strongest case for the claim is what happens to public space. Single traffic lane can move a few " +
                "hundred cars an hour; the same strip, given to pedestrians, cafés and trees, becomes a place where " +
                "people stay. Shops on car-free streets often report more customers, not fewer, because a walking " +
                "visitor passes every window instead of only the one they parked near.",
            "Yet “everyone” includes people for whom the car is not a convenience but a necessity. An elderly " +
                "resident with limited mobility, a nurse finishing night shift when buses no longer run, a plumber " +
                "carrying forty kilograms of tools: for them, a closed center can mean a longer, harder or more " +
                "expensive day. A policy that ignores them is not making the city better for everyone; it is shifting " +
                "costs onto the people least able to bear them.",
            "This does not defeat the claim so much as qualify it. The cities where car-free centers work best " +
                "are the ones that pair the ban with exceptions and alternatives: delivery windows in early morning, " +
                "permits for residents with disabilities, frequent night buses. With those in place, the benefits " +
                "reach nearly everyone, and the remaining costs are small and shared.",
            "In the end, closing a center to cars makes a city better for most of its residents, and it can make " +
                "it better for almost all of them, but only if policy is built around the people the car still " +
                "serves.",
        )

    val body = paragraphs.joinToString("\n\n")

    /** Абзац 4 после правки ученика (макет X10, «было — стало»). */
    const val REWRITTEN_PARAGRAPH =
        "This does not defeat the claim so much as qualify it. Pontevedra, in Spain, closed its center to through traffic in 1999, " +
            "yet delivery vans may still stop there for short periods and residents can reach their own garages. With those exceptions " +
            "in place, the benefits reach nearly everyone, and the remaining costs are small and shared."

    val tips =
        listOf(
            EssayTip(
                EssayTipKind.ARGUMENT,
                "Ответ на возражение — без единого примера",
                "The cities where car-free centers work best",
                "Какие города? Возражение в 3-м абзаце сильное, а ответ на него — список мер без места и результата. " +
                    "Назовите один город и что там изменилось.",
                paragraph = 3,
                more = 0,
            ),
            EssayTip(
                EssayTipKind.COHERENCE,
                "Вывод повторяет вступление",
                "makes a city better for most of its residents",
                "Это мысль первого абзаца почти теми же словами. Закончите тем, что следует из ваших доводов: с чего начать городу, " +
                    "который только планирует запрет.",
                paragraph = 4,
                more = 0,
            ),
            EssayTip(
                EssayTipKind.LANGUAGE,
                "Пропущен артикль",
                "as simple gain",
                "Перед исчисляемым существительным в единственном числе нужен артикль: a simple gain.",
                paragraph = 0,
                more = 4,
            ),
        )

    val band = EssayBand(BigDecimal("3.5"), BigDecimal("4.5"), BigDecimal("4"))

    const val ESSAY_ID = "00000000-0000-0000-0000-0000000000e1"

    val evaluation =
        EssayEvaluation(
            id = "00000000-0000-0000-0000-0000000000a1",
            essayId = ESSAY_ID,
            createdAt = "2026-12-10T12:00:00Z",
            body = body,
            words = 312,
            band = band,
            tips = tips,
            overTime = true,
            minutes = 34,
        )

    val writing =
        Essay(
            id = ESSAY_ID,
            kind = EssayKind.TRAINING,
            claim = topics[2].claim,
            instructions = INSTRUCTIONS,
            body = body,
            timed = true,
            startedAt = "2026-12-10T11:20:00Z",
            savedAt = "2026-12-10T11:54:00Z",
            words = 312,
            evaluating = false,
            rewrites = emptyList(),
            topicId = topics[2].id,
        )

    val scored = writing.copy(evaluation = evaluation)

    val rewrite =
        EssayRewrite(
            id = "00000000-0000-0000-0000-0000000000b1",
            paragraph = 3,
            before = paragraphs[3],
            after = REWRITTEN_PARAGRAPH,
            comment =
                "Теперь у ответа есть город и конкретные исключения — возражение из 3-го абзаца закрыто. Будет ещё сильнее, " +
                    "если одной фразой показать, кому из тех людей это помогло.",
            applied = EssayRewriteApplied.YES,
            createdAt = "2026-12-10T12:05:00Z",
        )

    val rewritten =
        scored.copy(
            body = paragraphs.toMutableList().also { it[3] = REWRITTEN_PARAGRAPH }.joinToString("\n\n"),
            rewrites = listOf(rewrite),
        )

    val list =
        EssayList(
            items =
                listOf(
                    EssaySummary(
                        ESSAY_ID,
                        EssayKind.TRAINING,
                        topics[2].claim,
                        "2026-12-10T12:00:00Z",
                        312,
                        evaluating = false,
                        band = band,
                        evaluatedAt = "2026-12-10T12:00:00Z",
                    ),
                    EssaySummary(
                        "00000000-0000-0000-0000-0000000000e2",
                        EssayKind.TRAINING,
                        topics[0].claim,
                        "2026-12-08T12:00:00Z",
                        41,
                        evaluating = false,
                    ),
                    EssaySummary(
                        "00000000-0000-0000-0000-0000000000e3",
                        EssayKind.MOCK,
                        topics[1].claim,
                        "2026-12-02T12:00:00Z",
                        287,
                        evaluating = false,
                        band = EssayBand(BigDecimal("2.5"), BigDecimal("3.5"), BigDecimal("3")),
                        evaluatedAt = "2026-12-02T12:00:00Z",
                    ),
                ),
            quota = quota,
        )
}
