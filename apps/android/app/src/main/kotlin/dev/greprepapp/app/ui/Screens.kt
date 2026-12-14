package dev.greprepapp.app.ui

import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import dev.greprepapp.app.R
import dev.greprepapp.design.Gp
import dev.greprepapp.design.SectionBackground

/** Вложенный экран: заголовок в одну строку и «Назад» — системный жест и кнопка в панели делают одно и то же. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun NestedScreen(
    title: String,
    onBack: () -> Unit,
    modifier: Modifier = Modifier,
    bottomBar: @Composable () -> Unit = {},
    content: @Composable (PaddingValues) -> Unit,
) {
    SectionBackground(modifier = modifier) {
        Scaffold(
            containerColor = Color.Transparent,
            bottomBar = bottomBar,
            topBar = {
                TopAppBar(
                    title = { Text(title) },
                    navigationIcon = {
                        IconButton(onClick = onBack) {
                            Icon(
                                painter = painterResource(R.drawable.ic_arrow_back),
                                contentDescription = stringResource(R.string.navigate_back),
                            )
                        }
                    },
                    colors =
                        TopAppBarDefaults.topAppBarColors(
                            containerColor = Color.Transparent,
                            scrolledContainerColor = Gp.colors.bg,
                            titleContentColor = Gp.colors.text,
                            navigationIconContentColor = Gp.colors.text,
                        ),
                )
            },
            content = content,
        )
    }
}
