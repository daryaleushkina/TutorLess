package dev.greprepapp.app.feature.theory

/**
 * Виды блока статьи, которые приложение умеет рисовать. В договоре TheoryBlock.kind — открытая строка (как
 * TrainingPreset.kind): сервер может добавить новый вид раньше, чем обновятся приложения, и незнакомый блок
 * пропускается, а статья остаётся на экране.
 */
object TheoryKind {
    const val TEXT = "text"
    const val STEPS = "steps"
    const val TRAPS = "traps"
    const val TABLE = "table"
    const val EXAMPLE = "example"
    const val DIAGRAM = "diagram"
    const val CHECK = "check"
}
